import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";
import * as HX from "../server/history-crypto.js";

function fill(s) {
	const t = Date.now();
	s.insert("u", "n", "#help", { id: "1", time: t - 3000, type: "message", nick: "Rebel", text: "hey" });
	s.insert("u", "n", "#help", { id: "2", time: t - 2000, type: "message", nick: "bob", text: "hi Rebel" });
	s.insert("u", "n", "#help", { id: "3", time: t - 1000, type: "message", nick: "Rebel_", text: "back" });
	s.insert("u", "n", "#help", { id: "4", time: t, type: "message", nick: "carol", text: "unrelated" });
	s.insert("u", "n", "#help", { id: "5", time: t, type: "mode", nick: "Rebel", text: "sets mode +v bob" });
}

test("a search for a name finds what they said, not only lines naming them", async () => {
	const s = new MessageStore(":memory:");
	fill(s);
	const ids = async (query, o = {}) => (await s.search("u", { query, ...o })).map((r) => r.msg.id).sort();
	assert.deepEqual(await ids("Rebel"), ["1", "2", "3"]); // said by Rebel / Rebel_, or naming them; not the mode line
	assert.deepEqual(await ids("rebel", { net: "n", buf: "#help" }), ["1", "2", "3"]);
	assert.deepEqual(await ids("from:Rebel"), ["1", "5"]); // from: is still the exact sender
	assert.deepEqual(await ids("carol"), ["4"]);
	assert.deepEqual(await ids("r_bel"), []); // LIKE wildcards are plain characters
	s.buildIndexes(); // and the same through the name index; from: then means what they said
	assert.deepEqual(await ids("Rebel"), ["1", "2", "3"]);
	assert.deepEqual(await ids("rebel", { net: "n", buf: "#help" }), ["1", "2", "3"]);
	assert.deepEqual(await ids("from:rebel"), ["1"]);
	assert.deepEqual(await ids("r_bel"), []);
});

test("the server gives up searching well before the browser stops waiting", () => {
	const src = readFileSync(new URL("../server/storage.js", import.meta.url), "utf8");
	const server = Number(/deadlineMs = ([\d_]+)/.exec(src)[1].replace(/_/g, ""));
	const client = readFileSync(new URL("../client/src/store.js", import.meta.url), "utf8");
	const browser = Number(/export function request\(obj, timeout = ([\d_]+)\)/.exec(client)[1].replace(/_/g, ""));
	assert.ok(server <= browser - 5000, `${server} vs ${browser}`);
	const modal = readFileSync(new URL("../client/src/components/SearchModal.vue", import.meta.url), "utf8");
	assert.match(modal, /mine !== runs/); // an older answer can't replace a newer one
});

test("encrypted history (no index) matches names the same way", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sn-"));
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	s.setCrypto(new HX.HistoryCrypto({ mode: "server", serverKey: HX.loadServerKey(path.join(dir, "history.key"), { create: true }) }));
	fill(s);
	assert.equal(s.hasEncrypted(), true);
	const ids = async (query) => (await s.search("u", { query })).map((r) => r.msg.id).sort();
	assert.deepEqual(await ids("Rebel"), ["1", "2", "3"]);
	assert.deepEqual(await ids("rebel hey"), ["1"]); // name and words together
	assert.deepEqual(await ids("carol"), ["4"]);
	fs.rmSync(dir, { recursive: true, force: true });
});
