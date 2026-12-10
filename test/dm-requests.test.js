import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";

function setup(settings = { dmRequests: true }) {
	const notified = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-req-")), "m.sqlite")),
		settings,
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast() {}, save() {}, saveSoon() {}, raw() {}, textLog() {}, hasClients: () => true, notifyHighlight: (n, b) => notified.push(b.name),
	};
	const net = new Network(s, { name: "Net", host: "127.0.0.1", nick: "alice", autoconnect: false });
	net.conn = { caps: { enabled: new Set(), available: new Map() }, registered: true, nick: "alice", isupport: new Map(), has: () => false, isChannel: (t) => /^[#&]/.test(t), casefold: (x) => x.toLowerCase(), raw() {} };
	return { net, notified };
}
const priv = (nick, target, text) => ({ command: "PRIVMSG", params: [target, text], nick, user: "u", host: "h", prefix: nick, tags: {}, time: new Date() });

test("a stranger's first DM is a request and doesn't notify; accepting makes it normal", () => {
	const { net, notified } = setup();
	net.handleInner(priv("mallory", "alice", "hi"));
	net.handleInner(priv("mallory", "alice", "hi again"));
	const b = net.getBuffer("mallory");
	assert.equal(b.request, true);
	assert.equal(net.bufferView(b).request, true);
	assert.deepEqual(notified, []);
	net.acceptRequest(b);
	net.handleInner(priv("mallory", "alice", "thanks"));
	assert.deepEqual(notified, ["mallory"]);
	net.buffers.delete(b.key); // closed
	net.handleInner(priv("mallory", "alice", "back"));
	assert.ok(!net.getBuffer("mallory").request, "stays accepted");
});

test("replying accepts; people you know, services and the setting off are never requests", () => {
	const { net } = setup({ dmRequests: true, callAllow: [{ net: "x", nick: "nobody" }] });
	net.handleInner(priv("bob", "alice", "hi"));
	net.handleInner(priv("alice", "bob", "hello"));
	assert.equal(net.getBuffer("bob").request, false);
	net.config.notify.push("carol");
	net.handleInner(priv("carol", "alice", "hi"));
	net.handleInner(priv("NickServ", "alice", "This nickname is registered"));
	net.ensureBuffer("dave", "query"); // you opened it
	net.handleInner(priv("dave", "alice", "hi"));
	for (const n of ["carol", "NickServ", "dave"]) assert.ok(!net.getBuffer(n).request, n);

	const off = setup({});
	off.net.handleInner(priv("mallory", "alice", "hi"));
	assert.ok(!off.net.getBuffer("mallory").request);
	assert.deepEqual(off.notified, ["mallory"]);
});
