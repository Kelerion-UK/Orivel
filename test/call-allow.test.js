import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCallAllow, DEFAULT_SETTINGS } from "../server/session.js";

test("the allowed-to-call list is cleaned: shape, duplicates (any case), junk and size", () => {
	assert.deepEqual(DEFAULT_SETTINGS.callAllow, []);
	assert.deepEqual(normalizeCallAllow("x"), []);
	const out = normalizeCallAllow([
		{ net: "n1", nick: "Bob" },
		{ net: "n1", nick: "bob" },
		{ net: "n2", nick: "bob" },
		{ net: "n1", nick: "has space" },
		{ net: "", nick: "x" },
		{ nick: "y" },
		null,
		{ net: "n1", nick: "a".repeat(200) },
	]);
	assert.deepEqual(out.map((e) => e.net + ":" + e.nick.slice(0, 5)), ["n1:Bob", "n2:bob", "n1:aaaaa"]);
	assert.equal(out[2].nick.length, 64);
	const many = Array.from({ length: 900 }, (_, i) => ({ net: "n", nick: "u" + i }));
	assert.equal(normalizeCallAllow(many).length, 500);
});
