import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";

function setup() {
	const events = [];
	const sent = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-clear-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {}, saveSoon() {}, raw() {}, textLog() {}, hasClients: () => true, notifyHighlight() {}, events, sent,
	};
	const net = new Network(s, { name: "Net", host: "127.0.0.1", nick: "alice", autoconnect: false });
	net.conn = { registered: true, chathistoryCap: true, isupport: new Map(), has: () => false, isChannel: (t) => /^[#&]/.test(t), raw: (c, p) => sent.push([c, ...(p || [])]) };
	return { s, net };
}
const say = (net, buf, id, time, text, opts) => net.addMessage(buf, { id, time, type: "message", nick: "bob", text, highlight: true }, opts);

test("Clear history deletes one conversation: messages, search, mentions and unread counts", async () => {
	const { s, net } = setup();
	const bob = net.ensureBuffer("bob", "query");
	const chan = net.ensureBuffer("#chan", "channel");
	say(net, bob, "a", Date.now() - 2000, "secret plans");
	say(net, chan, "b", Date.now() - 1000, "secret garden");
	net.clearHistory(bob);
	assert.deepEqual(s.store.before("alice", net.id, bob.key, Date.now() + 1000), []);
	assert.deepEqual((await s.store.search("alice", { query: "secret" })).map((r) => r.msg.id), ["b"]);
	assert.deepEqual((await s.store.mentions("alice")).map((r) => r.msg.id), ["b"]);
	assert.equal(bob.unread, 0);
	assert.equal(bob.highlights, 0);
	assert.equal(chan.unread, 1, "other conversations are left alone");
	assert.ok(s.events.some((e) => e.t === "buffer-clear" && e.bufId === bob.id));
});

test("the IRC server's own history can't bring cleared messages back, even after closing the window", async () => {
	const { s, net } = setup();
	let bob = net.ensureBuffer("bob", "query");
	const old = Date.now() - 5000;
	say(net, bob, "a", old, "old");
	net.clearHistory(bob);
	assert.equal(say(net, bob, "a", old, "old", { history: true }), null);
	assert.equal(await net.fetchOlderHistory(bob, net.clearedAt(bob.key) + 1), 0, "nothing older is asked for straight after clearing");
	assert.ok(!s.sent.some((l) => l[0] === "CHATHISTORY"));

	net.buffers.delete(bob.key); // closed
	bob = net.ensureBuffer("bob", "query");
	assert.equal(say(net, bob, "a", old, "old", { history: true }), null);
	net.fetchLatestHistory(bob);
	const asked = s.sent.find((l) => l[0] === "CHATHISTORY");
	assert.equal(asked[3], "timestamp=" + new Date(net.clearedAt(bob.key)).toISOString(), "only what came after");

	assert.ok(say(net, bob, "c", Date.now() + 1000, "new"), "new messages are kept");
	assert.ok(say(net, bob, "d", Date.now() + 900, "replayed but newer", { history: true }));
});

test("the mark follows a renamed conversation", () => {
	const { net } = setup();
	const bob = net.ensureBuffer("bob", "query");
	net.clearHistory(bob);
	const at = net.clearedAt("bob");
	net.renameBuffer(bob, "bobby");
	assert.equal(net.clearedAt("bobby"), at);
	assert.equal(net.clearedAt("bob"), 0);
});
