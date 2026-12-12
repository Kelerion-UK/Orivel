// What a window does with an incoming call: only reasons that hold for the whole account may decline,
// because one window's decline stops every other window ringing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { incomingAction, onLeave, ringMs } from "../client/src/lib/call-rules.js";

const ok = { busy: false, callsOn: true, supported: true, canCall: true, allowed: true };

test("a window that can't do calls itself stays quiet instead of declining for every window", () => {
	assert.equal(incomingAction(ok), "ring");
	assert.equal(incomingAction({ ...ok, supported: false }), "ignore");
	assert.equal(incomingAction({ ...ok, busy: true }), "busy");
	for (const k of ["callsOn", "canCall", "allowed"]) assert.equal(incomingAction({ ...ok, [k]: false }), "decline", k);
	assert.equal(incomingAction({ ...ok, supported: false, allowed: false }), "decline", "not allowed still declines");
});

test("closing a window hangs up its call, but a call that only rings there keeps ringing elsewhere", () => {
	assert.equal(onLeave("idle"), "none");
	assert.equal(onLeave("ringing"), "drop");
	for (const s of ["calling", "connecting", "active"]) assert.equal(onLeave(s), "end", s);
});

test("rings for the server's ring time, 45 s when it doesn't say", () => {
	assert.equal(ringMs(90), 90_000);
	assert.equal(ringMs(undefined), 45_000);
	assert.equal(ringMs(0), 45_000);
	assert.equal(ringMs(999), 120_000);
});
