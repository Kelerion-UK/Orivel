// Clicking a search result opens the conversation there, however far back; what lies between it and the recent
// lines is marked as missing and filled in, never silently left out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeRun } from "../client/src/lib/gaps.js";
import { MessageStore } from "../server/storage.js";

const N = 1000;
const store = new MessageStore(":memory:");
store.db.exec("BEGIN");
for (let i = 0; i < N; i++) store.insert("u", "n", "bob", { id: "m" + i, time: 1000 + Math.floor(i / 2), type: "message", nick: "bob", text: "line " + i }); // two to a moment
store.db.exec("COMMIT");
// As the server's "context" answers
function context(time, dir) {
	const older = dir === "after" ? [] : store.before("u", "n", "bob", time + 1, dir ? 100 : 60);
	const newer = dir === "before" ? [] : store.after("u", "n", "bob", dir ? time : time + 1, dir ? 100 : 40);
	return { messages: [...older, ...newer], start: dir !== "after" && older.length < (dir ? 100 : 60), end: dir !== "before" && newer.length < (dir ? 100 : 40) };
}
const num = (m) => Number(m.id.slice(1));
/** Every place where lines are missing has a mark. (A run that ends exactly where the next starts keeps its mark
 *  until the next load shows there's nothing in between.) */
function honest(list, gaps, note) {
	assert.equal(new Set(list.map((m) => m.id)).size, list.length);
	for (let i = 1; i < list.length; i++) assert.ok(gaps.has(list[i].id) || num(list[i]) === num(list[i - 1]) + 1, `${note}: at ${list[i].id} after ${list[i - 1].id}`);
}
const timeOf = (i) => 1000 + Math.floor(i / 2);
const jump = (list, gaps, i) => {
	const c = context(timeOf(i));
	return mergeRun(list, c.messages, gaps, c);
};
const fill = (list, gaps, id, dir) => {
	const at = list.findIndex((m) => m.id === id);
	const c = context(list[dir === "before" ? at : at - 1].time, dir);
	return mergeRun(list, c.messages, gaps, dir === "before" ? { ...c, end: true } : { ...c, start: true });
};

test("a jump marks the gap, and filling it from either side closes it", () => {
	for (const dir of ["after", "before"]) {
		const gaps = new Set();
		let list = jump(store.before("u", "n", "bob", 1e9, 100), gaps, 300);
		assert.ok(list.some((m) => m.id === "m300"));
		assert.deepEqual([...gaps], ["m900"]);
		honest(list, gaps, "jump");
		let steps = 0;
		while (gaps.size) {
			list = fill(list, gaps, [...gaps][0], dir);
			honest(list, gaps, dir);
			assert.ok(++steps < 20);
		}
		assert.deepEqual(list.map(num), Array.from({ length: N - num(list[0]) }, (_, k) => num(list[0]) + k));
	}
});

test("any order of jumps and fills keeps the marks right", () => {
	let seed = 7;
	const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
	for (let round = 0; round < 40; round++) {
		const gaps = new Set();
		let list = store.before("u", "n", "bob", 1e9, 100);
		for (let k = 0; k < 12; k++) {
			const g = [...gaps];
			list = g.length && rnd(2) ? fill(list, gaps, g[rnd(g.length)], rnd(2) ? "after" : "before") : jump(list, gaps, rnd(N));
			honest(list, gaps, `round ${round}, step ${k}`);
		}
		for (let n = 0; gaps.size; n++) {
			list = fill(list, gaps, [...gaps][0], rnd(2) ? "after" : "before");
			assert.ok(n < 40, "every gap closes");
		}
		assert.equal(list.length, N - num(list[0]), "with nothing missing");
	}
});

test("nearby or already loaded: nothing is marked", () => {
	const gaps = new Set();
	const recent = store.before("u", "n", "bob", 1e9, 100);
	jump(recent, gaps, 950);
	jump(recent, gaps, 880); // reaches the recent ones
	assert.equal(gaps.size, 0);
	assert.deepEqual(mergeRun(recent, [], gaps, {}), recent);
});

test("a search result goes through the message list, which draws as far back as it needs", () => {
	const read = (f) => readFileSync(new URL("../client/src/" + f, import.meta.url), "utf8");
	const search = read("components/SearchModal.vue");
	assert.match(search, /jumpToMessage\(r\)/);
	assert.doesNotMatch(search, /scrollIntoView/); // only finds lines already drawn
	assert.match(read("components/MessageList.vue"), /watch\(\(\) => state\.ui\.jump, takeJump\)/);
});
