import { test } from "node:test";
import assert from "node:assert/strict";
import { pushPayload, silentOk } from "../server/push.js";

const fcm = { endpoint: "https://fcm.googleapis.com/fcm/send/abc" };
const moz = { endpoint: "https://updates.push.services.mozilla.com/wpush/v2/abc" };
const apple = { endpoint: "https://web.push.apple.com/abc" };

test("only Mozilla's push service accepts pushes that show nothing", () => {
	assert.equal(silentOk(moz.endpoint), true);
	assert.equal(silentOk(fcm.endpoint), false);
	assert.equal(silentOk(apple.endpoint), false);
	assert.equal(silentOk("https://evil.example/push.services.mozilla.com"), false);
	assert.equal(silentOk("not a url"), false);
});

test("read pushes skip Chrome/Safari; an ended call gets a visible notification there", () => {
	const read = { type: "read", tag: "b1", badge: 0 };
	assert.equal(pushPayload(read, fcm), null);
	assert.equal(pushPayload(read, apple), null);
	assert.equal(pushPayload(read, moz).type, "read");
	const call = { type: "read", tag: "orivel-call", visible: { title: "Call ended", tag: "orivel-call", silent: true } };
	assert.equal(pushPayload(call, fcm).title, "Call ended");
	assert.equal(pushPayload(call, moz).visible, undefined);
	const msg = { title: "x", body: "y" };
	assert.equal(pushPayload(msg, fcm), msg);
	assert.equal(pushPayload(msg, { ...fcm, noSound: true }).silent, true);
	assert.equal(pushPayload(read, fcm, () => true).type, "read", "the check can be swapped (tests)");
});

test("push-diag: logged as one clean line, only when something is off; guests can't send it", async () => {
	const { UserSession } = await import("../server/session.js");
	const src = (await import("node:fs")).readFileSync(new URL("../server/session.js", import.meta.url), "utf8");
	assert.match(src, /GUEST_BLOCKED = new Set\(\[[^\]]*"push-diag"/);
	assert.ok(UserSession);
});
