// A page sends unconfirmed messages again after reconnecting (phone lost signal mid-send). The server must
// post each one once, however many times it arrives; the page gives up on ones that waited too long.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UserSession } from "../server/session.js";
import { resendPlan, OUTBOX_MAX_AGE } from "../client/src/lib/pending.js";

function fakeSession() {
	const sent = [];
	const buf = { id: "n1/#chan", key: "#chan", name: "#chan", type: "channel" };
	const net = { id: "n1", buffers: new Map([["#chan", buf]]), sendMessage: (b, text, opts) => sent.push({ text, tempId: opts.tempId }), sendTyping() {} };
	const s = Object.create(UserSession.prototype);
	Object.assign(s, { networks: new Map([["n1", net]]), send() {} });
	const say = (text, tempId) => s.onClientMessage({}, { t: "send", netId: "n1", bufId: "n1/#chan", text, tempId });
	return { s, sent, say };
}

test("a message sent again with the same temporary id is posted once", async () => {
	const { sent, say } = fakeSession();
	await say("hello", "t-1");
	await say("hello", "t-1");
	await say("hello", "t-2");
	assert.deepEqual(sent.map((x) => x.tempId), ["t-1", "t-2"], "same words, new id: a new message");
	await say("no id", undefined);
	await say("no id", undefined);
	assert.equal(sent.filter((x) => x.text === "no id").length, 2, "without an id nothing is deduplicated");
});

test("remembered ids are bounded: an hour, and at most 1000", () => {
	const { s } = fakeSession();
	const real = Date.now;
	try {
		let now = 1_000_000_000;
		Date.now = () => now;
		assert.equal(s.firstSend("old"), true);
		now += 3_600_001;
		assert.equal(s.firstSend("new"), true);
		assert.equal(s.sentTempIds.has("old"), false, "an hour on, forgotten");
		for (let i = 0; i < 1500; i++) s.firstSend("x" + i);
		assert.ok(s.sentTempIds.size <= 1000);
		assert.equal(s.firstSend("x1499"), false);
	} finally {
		Date.now = real;
	}
});

test("after a reconnect: recent unsent messages go again, ones that waited too long are given up", () => {
	const now = 5_000_000;
	const fresh = { id: "t-a", time: now - 30_000, out: { t: "send" } };
	const stale = { id: "t-b", time: now - OUTBOX_MAX_AGE - 1, out: { t: "send" } };
	const noOut = { id: "t-c", time: now };
	const { resend, expire } = resendPlan([fresh, stale, noOut], now);
	assert.deepEqual(resend, [fresh]);
	assert.deepEqual(expire, [stale, noOut]);
});
