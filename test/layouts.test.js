// Layout → Tiled / Floating: the pane tree and window list (client/src/lib/layout.js), and the
// server's "layouts" switch that offers them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

globalThis.localStorage ??= (() => {
	const m = new Map();
	return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
})();
const L = await import("../client/src/lib/layout.js");

const bufs = () => L.leaves().map((l) => l.bufId);

test("tiled: split, move, swap, resize and close panes", () => {
	L.layout.tree = null;
	L.ensureTree("a");
	L.showInPane("b"); // replaces the focused pane's conversation
	assert.deepEqual(bufs(), ["b"]);
	const first = L.leaves()[0].id;
	L.splitPane(first, "right", "c");
	assert.deepEqual(bufs(), ["b", "c"]);
	assert.equal(L.layout.tree.dir, "row");
	L.splitPane(first, "top", "d");
	assert.deepEqual(bufs(), ["d", "b", "c"], "d above b, both left of c");
	// dropping a conversation that's already shown moves it (never two panes of one conversation)
	L.splitPane(L.leaves().find((l) => l.bufId === "c").id, "bottom", "d");
	assert.deepEqual(bufs(), ["b", "c", "d"]);
	// the middle of a pane: swap with the pane that shows it
	L.placeInPane(L.leaves()[0].id, "d");
	assert.deepEqual(bufs(), ["d", "c", "b"]);
	// showing one that's on screen just focuses its pane
	L.showInPane("c");
	assert.equal(L.focusedLeaf().bufId, "c");
	assert.deepEqual(bufs(), ["d", "c", "b"]);
	// ratios stay within 15–85%
	L.setRatio(L.layout.tree.id, 0.99);
	assert.equal(L.layout.tree.ratio, 0.85);
	// closing collapses the split; the last pane can't be closed
	for (const l of L.leaves().slice(1)) L.closePane(l.id);
	assert.deepEqual(bufs(), ["d"]);
	L.closePane(L.leaves()[0].id);
	assert.deepEqual(bufs(), ["d"]);
	// closed conversations disappear from the layout
	L.splitPane(L.leaves()[0].id, "left", "e");
	L.pruneLayout((id) => id !== "d");
	assert.deepEqual(bufs(), ["e"]);
	assert.ok(JSON.parse(localStorage.getItem("orivel.layout")).tree, "saved");

	// The split buttons: an empty pane, filled by the next conversation picked (moved, if it's shown)
	L.splitPane(L.leaves()[0].id, "right", "f");
	L.splitPane(L.leaves().find((l) => l.bufId === "e").id, "bottom", "");
	assert.deepEqual(bufs(), ["e", "", "f"]);
	assert.equal(L.focusedLeaf().bufId, "", "the empty pane is current");
	L.pruneLayout(() => false);
	assert.ok(bufs().includes(""), "empty panes aren't pruned");
	L.layout.tree = null;
	L.ensureTree("e");
	L.splitPane(L.leaves()[0].id, "right", "f");
	L.splitPane(L.leaves()[0].id, "bottom", "");
	L.showInPane("g");
	assert.deepEqual(bufs(), ["e", "g", "f"]);
	L.splitPane(L.leaves()[0].id, "right", "");
	L.showInPane("f"); // already in a pane: moved into the empty one
	assert.deepEqual(bufs(), ["e", "f", "g"]);
});

test("floating: open, raise, clamp, close", () => {
	L.layout.wins = [];
	const area = { width: 1000, height: 700 };
	const a = L.openWindow("a", area);
	const b = L.openWindow("b", area);
	assert.ok(b.z > a.z, "newest on top");
	assert.equal(L.topWindow().bufId, "b");
	L.openWindow("a", area); // already open: brought to the front, not duplicated
	assert.equal(L.layout.wins.length, 2);
	assert.equal(L.topWindow().bufId, "a");
	const w = L.layout.wins[0];
	Object.assign(w, { x: 5000, y: -50, w: 5000, h: 10 });
	L.clampWindow(w, area);
	assert.deepEqual([w.x, w.y, w.w, w.h], [0, 0, 1000, L.MIN_SIZE.h], "kept inside the area, at least the minimum size");
	w.min = true;
	assert.equal(L.topWindow().bufId, "b", "minimised windows aren't on top");
	L.closeWindow("b");
	assert.deepEqual(L.layout.wins.map((x) => x.bufId), ["a"]);
});

test("the server offers layouts only when config says \"layouts\": true", async () => {
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-layouts-"));
	const off = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	assert.equal(off.publicInfo().layouts, false);
	off.config.layouts = true;
	assert.equal(off.publicInfo().layouts, true);
	// "registered": account users always qualify (guests: see guest.test.js)
	const { UserSession } = await import("../server/session.js");
	const { hashPassword } = await import("../server/auth.js");
	UserSession.create(path.join(home, "users"), "acct", hashPassword("pw"));
	off.reload();
	off.config.layouts = "registered";
	assert.equal(off.sessions.get("acct").layoutsAllowed(), true);
	off.config.layouts = false;
	assert.equal(off.sessions.get("acct").layoutsAllowed(), false);
});
