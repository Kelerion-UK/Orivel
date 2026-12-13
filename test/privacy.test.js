// Privacy review (2026-12): what Orivel gives away by itself, and what it writes to the system log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "../server/network.js";
import { OrivelServer } from "../server/index.js";

function fakeNet() {
	const sent = [];
	const net = Object.create(Network.prototype);
	net.conn = { raw: (cmd, params) => sent.push([cmd, ...params]) };
	net.ctcpVersion = () => "Orivel";
	return { net, sent };
}

test("CTCP replies are flood-limited (a burst from many people can't get us disconnected)", () => {
	const { net, sent } = fakeNet();
	for (let i = 0; i < 20; i++) net.replyCtcp("user" + i, "VERSION", "");
	assert.equal(sent.length, 4, "4 replies per 10 seconds, the rest ignored");
	net.replyCtcp("x", "FINGER", "");
	net.replyCtcp("x", "USERINFO", "");
	assert.equal(sent.length, 4, "unknown CTCPs get nothing (and don't use up the allowance)");
});

test("CTCP TIME is UTC (the server's time zone isn't given away); PING echoes at most 64 characters", async () => {
	const { net, sent } = fakeNet();
	net.replyCtcp("bob", "TIME", "");
	await new Promise((r) => setImmediate(r)); // an add-on may answer a moment later
	assert.match(sent[0][2], /^\x01TIME .+ GMT\x01$/);
	net.replyCtcp("bob", "PING", "x".repeat(500));
	assert.equal(sent[1][2], `\x01PING ${"x".repeat(64)}\x01`);
});

test("routine push activity (who was read, each delivery) is only logged when debug.push is on", () => {
	const lines = [];
	const orig = console.log;
	console.log = (l) => lines.push(l);
	try {
		const server = Object.create(OrivelServer.prototype);
		server.config = {};
		server.debugLog("push", "[push] alice: bob read by phone");
		assert.deepEqual(lines, []);
		server.config = { debug: { push: true } };
		server.debugLog("push", "[push] alice: bob read by phone");
		assert.deepEqual(lines, ["[push] alice: bob read by phone"]);
	} finally {
		console.log = orig;
	}
});
