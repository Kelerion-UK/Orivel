// The Settings → Notifications Test button says which link in the chain is broken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnosePush } from "../client/src/lib/push-test.js";

test("Test button: permission, subscription, server copy, delivery and showing each get their own message", async () => {
	const listeners = new Set();
	const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/xyz" };
	let hasSub = true;
	let permission = "granted";
	const state = { pushDevices: [{ endpoint: sub.endpoint }] };
	const sw = { addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
	let answer = { ok: true, results: [{ status: 201 }] };
	const req = async () => answer;
	const push = { testPush: (o = {}) => diagnosePush({ state, req, sw, permission, currentSubscription: async () => (hasSub ? sub : null), ...o }) };

	permission = "denied";
	assert.match((await push.testPush()).text, /aren't allowed.*denied/);
	permission = "granted";

	hasSub = false;
	assert.match((await push.testPush()).text, /no push subscription/);
	hasSub = true;

	state.pushDevices = [];
	assert.match((await push.testPush()).text, /doesn't know/);
	state.pushDevices = [{ endpoint: sub.endpoint }];

	answer = { ok: false, results: [{ status: 410, gone: true }] };
	assert.match((await push.testPush()).text, /has ended \(410\)/);

	answer = { ok: true, results: [{ status: 201 }] };
	assert.match((await push.testPush({ waitMs: 50 })).text, /hadn't received it/);

	const p = push.testPush({ waitMs: 2000 });
	await new Promise((r) => setTimeout(r, 20));
	for (const f of listeners) f({ data: { type: "push-test-result", shown: true } });
	const ok = await p;
	assert.equal(ok.ok, true);
	assert.match(ok.text, /Received and shown/);
});
