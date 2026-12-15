import { test } from "node:test";
import assert from "node:assert/strict";
import { summaryParts, evKind } from "../client/src/lib/events.js";
import { leaveReason } from "../client/src/lib/events.js";

const ev = (type, nick, text) => ({ type, nick, text });

test("grouped join/leave lines: one segment per kind, up to four names, cancel-outs", () => {
	const segs = summaryParts([ev("join", "gina"), ev("join", "hank"), ev("part", "ivan"), ev("join", "judy"), ev("quit", "kyle")]);
	assert.deepEqual(segs.map((s) => [s.kind, s.icon, s.nicks, s.more, s.verb]), [
		["join", "→", ["gina", "hank", "judy"], 0, "joined"],
		["left", "←", ["ivan", "kyle"], 0, "left"],
	]);
	const five = summaryParts(["a", "b", "c", "d", "e"].map((n) => ev("join", n)))[0];
	assert.deepEqual([five.nicks, five.more], [["a", "b", "c"], 2], "five: three names and 2 more");
	const four = summaryParts(["a", "b", "c", "d"].map((n) => ev("join", n)))[0];
	assert.deepEqual([four.nicks, four.more], [["a", "b", "c", "d"], 0], "four: never 'and 1 more'");
	assert.deepEqual(summaryParts([ev("join", "x"), ev("quit", "x")]).map((s) => s.verb), ["joined and left again"]);
	assert.deepEqual(summaryParts([ev("nick", "old", "new")]).map((s) => s.verb), ["old is now new"]);
	assert.deepEqual(["join", "part", "quit", "nick", "mode"].map((t) => evKind({ type: t })), ["join", "left", "left", "nick", "other"]);
});

test("empty quit reasons aren't shown", () => {
	assert.equal(leaveReason("Quit: "), "");
	assert.equal(leaveReason("Quit:"), "");
	assert.equal(leaveReason(""), "");
	assert.equal(leaveReason("Quit: gone to bed"), "Quit: gone to bed");
	assert.equal(leaveReason("Ping timeout: 240 seconds"), "Ping timeout: 240 seconds");
});

test("the collapsed line names everyone the expanded list shows", () => {
	// mike_42 quit, louise30 joined and left, Gloriana joined: louise30 used to vanish from the summary
	const segs = summaryParts([ev("quit", "mike_42"), ev("join", "louise30"), ev("part", "louise30"), ev("join", "Gloriana")]);
	assert.deepEqual(segs.map((s) => [s.kind, s.nicks, s.verb]), [
		["join", ["Gloriana"], "joined"],
		["left", ["mike_42"], "left"],
		["other", ["louise30"], "joined and left again"],
	]);
	assert.deepEqual(summaryParts([ev("part", "amy"), ev("join", "amy")]).map((s) => [s.nicks, s.verb]), [[["amy"], "left and came back"]]);
});
