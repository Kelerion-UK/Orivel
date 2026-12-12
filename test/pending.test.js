// After a reconnect the page keeps its unconfirmed messages, unless the backlog shows the server got them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sentCopy } from "../client/src/lib/pending.js";

const pending = { id: "t-abc", time: 1_000_000, text: "hello", self: true, pending: true };

test("a backlog copy with the same temporary id means it was sent", () => {
	assert.equal(sentCopy([{ id: "m1", tempId: "t-abc", self: true, text: "hello", time: 1_000_100 }], pending), true);
});

test("without the id, your own line with the same text sent since counts (no labeled-response)", () => {
	assert.equal(sentCopy([{ id: "m1", self: true, text: "hello", time: 1_000_100 }], pending), true);
	assert.equal(sentCopy([{ id: "m1", self: true, text: "hello", time: 1_000_000 - 30_000 }], pending), true, "a server clock a little behind");
});

test("someone else's line, other text, or an old line of yours doesn't", () => {
	assert.equal(sentCopy([{ id: "m1", nick: "bob", text: "hello", time: 1_000_100 }], pending), false);
	assert.equal(sentCopy([{ id: "m1", self: true, text: "hello there", time: 1_000_100 }], pending), false);
	assert.equal(sentCopy([{ id: "m1", self: true, text: "hello", time: 1_000_000 - 3_600_000 }], pending), false, "said the same an hour ago");
	assert.equal(sentCopy([], pending), false);
});
