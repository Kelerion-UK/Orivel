import { test } from "node:test";
import assert from "node:assert/strict";
import { popupReason } from "../client/src/lib/notify.js";

test("the pop-up says why a message got your attention", () => {
	const chan = { type: "channel" };
	const dm = { type: "query" };
	assert.equal(popupReason(chan, { highlight: true }), "Mentioned you");
	assert.equal(popupReason(dm, { type: "message" }), "Direct message");
	assert.equal(popupReason(dm, { type: "notice" }), "Notice");
	assert.equal(popupReason(chan, { type: "message" }), "Watching this conversation");
	assert.equal(popupReason(dm, { highlight: true }), "Mentioned you");
});
