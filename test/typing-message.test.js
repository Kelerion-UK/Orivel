import { test } from "node:test";
import assert from "node:assert/strict";
import { isTypingMessage } from "../client/src/lib/typing.js";

test("typing dots: messages and /me, not other commands", () => {
	for (const t of ["hello", "/me waves", "/ME waves", "/me  x"]) assert.equal(isTypingMessage(t), true, t);
	for (const t of ["", "/", "/m", "/me", "/me ", "/msg bob hi", "/join #a", "/mean", "/meow hi"]) assert.equal(isTypingMessage(t), false, t);
});
