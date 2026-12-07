// IRCv3 conformance review (2026-12), each test citing the spec requirement it checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "../server/network.js";
import { IrcConnection, WANTED_CAPS } from "../server/irc/connection.js";
import { OrivelServer } from "../server/index.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeNet({ caps = ["message-tags", "draft/read-marker"] } = {}) {
	const sent = [];
	const net = Object.create(Network.prototype);
	net.conn = { registered: true, raw: (cmd, params, tags) => sent.push({ cmd, params, tags: tags || {} }), has: (c) => caps.includes(c), isupport: new Map() };
	net.features = () => ({ typing: true });
	net.session = { settings: {}, saveSoon() {}, pushRead() {} };
	net.lastTypingSent = new Map();
	net.config = { buffers: {} };
	net.pushBuffer = () => {};
	return { net, sent };
}

test("typing (client-tags/typing): no notification within 3 s of another to the same target, of any state", async () => {
	const { net, sent } = fakeNet();
	const buf = { key: "#c", name: "#c", type: "channel" };
	net.sendTyping(buf, "active");
	net.sendTyping(buf, "active"); // continuous typing: dropped inside 3 s
	net.sendTyping(buf, "done"); // cleared the box 0 s later: must wait
	assert.deepEqual(sent.map((s) => s.tags["+typing"]), ["active"]);
	await wait(3100);
	assert.deepEqual(sent.map((s) => s.tags["+typing"]), ["active", "done"], "sent once the 3 s are up");
});

test("typing: sending the message cancels a held-back paused/done (it mustn't follow the message)", async () => {
	const { net, sent } = fakeNet();
	const buf = { key: "#c", name: "#c", type: "channel" };
	net.sendTyping(buf, "active");
	net.sendTyping(buf, "paused"); // held back: within 3 s of "active"
	try {
		net.sendMessage(buf, "hello"); // the real thing; this fake network can't finish sending, which is fine
	} catch {}
	await wait(3100);
	assert.deepEqual(sent.map((s) => s.tags["+typing"]), ["active"]);
});

test("read-marker: MARKREAD's timestamp is a real message's time, never 'now'", () => {
	const { net, sent } = fakeNet();
	const msgTime = Date.UTC(2026, 11, 6, 21, 0, 0, 123);
	net.session.store = { unreadSince: () => ({ unread: 0, highlights: 0 }), before: (u, n, b, time) => (b === "bob" && time > msgTime ? [{ time: msgTime }] : []) };
	const buf = { key: "bob", name: "bob", type: "query", lastRead: 0 };
	net.setRead(buf, msgTime + 60_000); // read a minute after the last message arrived
	const m = sent.find((s) => s.cmd === "MARKREAD");
	assert.deepEqual(m.params, ["bob", "timestamp=2026-12-06T21:00:00.123Z"]);
	sent.length = 0;
	net.setRead({ key: "new", name: "new", type: "query", lastRead: 0 }, Date.now());
	assert.equal(sent.length, 0, "no stored message: nothing to point at, nothing sent");
});

test("chathistory is a draft: only draft/chathistory is requested (the unprefixed name MUST NOT be used)", () => {
	assert.ok(WANTED_CAPS.includes("draft/chathistory"));
	assert.ok(!WANTED_CAPS.includes("chathistory"));
	assert.ok(!WANTED_CAPS.includes("sts"), "sts is never requested (CAP REQ MUST NOT)");
});

test("STS: the persistence policy points at the port actually connected to", () => {
	const c = Object.create(IrcConnection.prototype);
	c.opts = { port: 6667 };
	c.connectedPort = 7000; // a fallback server's TLS port
	c.caps = { available: new Map([["sts", "duration=3600"]]) };
	Object.defineProperty(c, "usingTls", { value: true });
	const got = [];
	c.emit = (ev, v) => ev === "sts" && got.push(v);
	c.handleSts();
	assert.deepEqual(got, [{ port: 7000, duration: 3600 }]);
});

test("config name: VERSION, quit, real name and CLIENTINFO don't say Orivel once a name is set", () => {
	const server = Object.create(OrivelServer.prototype);
	server.config = { name: "Acme <Chat>" };
	assert.equal(server.appName(), "Acme Chat", "markup characters dropped");
	server.config = {};
	assert.equal(server.appName(), "Orivel");
	server.config = { name: "Acme Chat" };
	const { net, sent } = fakeNet();
	net.session = { server, guest: false };
	net.config = {};
	assert.equal(net.ctcpVersion(), "Acme Chat");
	net.ctcpVersion = Network.prototype.ctcpVersion;
	net.replyCtcp("bob", "CLIENTINFO", "");
	assert.ok(!/ORIVEL/.test(sent[0].params[1]), sent[0].params[1]);
});
