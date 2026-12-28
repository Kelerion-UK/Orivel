import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTIONS, defaultsForProfile } from "../client/src/lib/actions.js";

test("Previous messages is an everyday item for any nick, online or not", () => {
	const a = ACTIONS.find((x) => x.id === "history");
	assert.equal(a.role, "regular");
	assert.equal(a.builtin, "message"); // opens the DM, which loads its stored history
	assert.equal(a.when({ isMe: false }), true); // nothing about being online or sharing a channel
	assert.equal(a.when({ isMe: true }), false);
	for (const p of ["regular", "chanop", "ircop"]) assert.equal(defaultsForProfile(p).history, true, p);
});
