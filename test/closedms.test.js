import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";

function session(dir) {
	const events = [];
	return {
		username: "alice",
		store: new MessageStore(path.join(dir, "messages.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		pushRead() {},
		events,
	};
}

test("bulk-closing DMs keeps history, pinned and unread ones", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cdm-"));
	const s = session(dir);
	const day = 86400_000;
	const net = new Network(s, { id: "n", host: "x", nick: "me", queries: ["old", "recent", "pinned", "unread"], buffers: { pinned: { pinned: true }, unread: { lastRead: 0 }, old: { lastRead: Date.now() }, recent: { lastRead: Date.now() } } });
	const put = (buf, t) => s.store.insert("alice", "n", buf, { id: buf + t, time: t, type: "message", nick: buf, text: "hi" });
	put("old", Date.now() - 100 * day);
	put("recent", Date.now() - day);
	put("pinned", Date.now() - 100 * day);
	put("unread", Date.now() - 100 * day);
	net.buffers.get("unread").unread = 1;

	assert.equal(net.closeQueries({ olderThanDays: 30, dryRun: true }).count, 1, "only 'old' is quiet, unpinned and read");
	assert.deepEqual(net.closeQueries({ olderThanDays: 30 }).names, ["old"]);
	assert.ok(!net.getBuffer("old"));
	assert.deepEqual(net.config.queries.sort(), ["pinned", "recent", "unread"]);
	assert.equal(net.config.buffers.old.lastRead > 0, true, "read position kept for when it's reopened");
	assert.equal(s.store.before("alice", "n", "old", Date.now() + 1, 10).length, 1, "history kept");

	const r = net.closeQueries({ keepUnread: false });
	assert.deepEqual(r.names.sort(), ["recent", "unread"]);
	assert.deepEqual(net.config.queries, ["pinned"]);
	assert.ok(s.events.some((e) => e.t === "buffer-remove" && e.bufId === "n/recent"));
});

test("orivel close-dms works with the service stopped", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cdm-cli-"));
	fs.mkdirSync(path.join(home, "users"));
	const file = path.join(home, "users", "alice.json");
	fs.writeFileSync(file, JSON.stringify({ password: "x", networks: [{ id: "a", name: "Example Chat", queries: ["bob", "alice", "keep"], buffers: { keep: { pinned: true } } }, { id: "b", name: "Other", queries: ["zed"] }] }));
	const run = (...a) => execFileSync(process.execPath, ["bin/orivel.js", "close-dms", ...a], { env: { ...process.env, ORIVEL_HOME: home }, encoding: "utf8" });
	assert.match(run("--dry-run", "--network", "Example*"), /Would close 2 direct messages/);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).networks[0].queries.length, 3, "dry run changes nothing");
	assert.match(run("--network", "Example*"), /Closed 2 direct messages/);
	const after = JSON.parse(fs.readFileSync(file, "utf8")).networks;
	assert.deepEqual(after[0].queries, ["keep"]);
	assert.deepEqual(after[1].queries, ["zed"], "other network untouched");
});

test("offline close-dms uses the network's own CASEMAPPING, so a pinned DM is kept", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cdm-cm-"));
	fs.mkdirSync(path.join(home, "users"));
	const file = path.join(home, "users", "alice.json");
	// ascii: "[" folds to itself, so the window key is "k[1]" (rfc1459 would make it "k{1}" and miss the pin)
	fs.writeFileSync(file, JSON.stringify({ password: "x", networks: [{ id: "a", name: "Ascii", casemapping: "ascii", queries: ["K[1]", "other"], buffers: { "k[1]": { pinned: true } } }] }));
	execFileSync(process.execPath, ["bin/orivel.js", "close-dms", "alice"], { env: { ...process.env, ORIVEL_HOME: home }, encoding: "utf8" });
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).networks[0].queries, ["K[1]"]);
	assert.ok(!fs.existsSync(file + ".tmp"), "written through a temporary file, none left behind");
});

test("a closed DM that reopens counts only the new message as unread", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cdm-reopen-"));
	const s = session(dir);
	const net = new Network(s, { id: "n", host: "x", nick: "me", queries: ["amara"], buffers: {} });
	const t0 = Date.now() - 3600_000;
	for (let i = 0; i < 300; i++) s.store.insert("alice", "n", "amara", { id: "h" + i, time: t0 + i, type: "message", nick: "amara", text: "old " + i });
	const b = net.getBuffer("amara");
	assert.equal(b.unread, 0, "history with no saved read position counts as read");
	net.setRead(b, t0 + 299);
	net.removeBuffer(b);
	assert.equal(net.config.buffers.amara?.lastRead, t0 + 299, "the × keeps the read position");
	const again = net.ensureBuffer("amara", "query");
	net.addMessage(again, { type: "message", nick: "amara", text: "hello again" });
	assert.equal(again.unread, 1);

	// Closed by an older version, which dropped the read position altogether (and that one was read)
	net.setRead(again, s.store.newestTime("alice", "n", "amara"));
	await new Promise((r) => setTimeout(r, 5)); // the next message is newer than the read mark
	delete net.config.buffers.amara;
	net.buffers.delete("amara");
	const old = net.ensureBuffer("amara", "query");
	net.addMessage(old, { type: "message", nick: "amara", text: "one more" });
	assert.equal(old.unread, 1);
});
