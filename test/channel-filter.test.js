// "Join a channel": the list follows what is typed in the one box (Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexChannels, filterChannels } from "../client/src/lib/channel-filter.js";

const LIST = [
	{ name: "#lounge", users: 40, topic: "All about \x02mu\x02sic" },
	{ name: "#livemusic", users: 30, topic: "" },
	{ name: "#Music", users: 20, topic: "Share songs" },
	{ name: "##music-chat", users: 10, topic: undefined },
	{ name: "#help", users: 5, topic: "Ask here" },
];
const names = (q) => filterChannels(indexChannels(LIST), q).map((c) => c.name);

test("names that start with the text come first, then names containing it, then topics", () => {
	assert.deepEqual(names("music"), ["#Music", "##music-chat", "#livemusic", "#lounge"]);
});
test("works with or without the #, in any case, and ignores stray spaces", () => {
	assert.deepEqual(names("#mus"), ["#Music", "##music-chat"]);
	assert.deepEqual(names(" MUSIC-C "), ["##music-chat"]);
});
test("an empty box or just # shows everything; no match shows nothing", () => {
	assert.equal(names("").length, 5);
	assert.equal(names("#").length, 5);
	assert.deepEqual(names("zzz"), []);
});
