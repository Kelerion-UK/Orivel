// Search comes in pages: following `next` to the end gives every match once, whichever way it is looked up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore, SKIP_MAX } from "../server/storage.js";
import * as HX from "../server/history-crypto.js";

const N = 3000;
function fill(s, from = 1) {
	s.db.exec("BEGIN");
	// three lines to a moment; every 3rd by bob, every 4th says "G-Line", half of them in #a
	for (let i = from; i < from + N; i++) {
		s.insert("u", "n", i % 2 ? "#a" : "#b", { id: "m" + i, time: 1_600_000_000_000 + Math.floor(i / 3), type: "message", nick: i % 3 ? (i % 5 ? "amy" : "amy_") : "bob", text: i % 4 ? "hi" : "G-Line for x" });
		s.insert("other", "n", "#a", { id: "o" + i, time: 1_600_000_000_000, type: "message", nick: "bob", text: "gline" });
	}
	s.db.exec("COMMIT");
}
async function pages(s, o, limit = 70) {
	const got = [];
	let before = null;
	for (let n = 0; n < 200; n++) {
		const r = await s.searchParts("u", { limit, ...o, before });
		assert.ok(r.complete);
		assert.ok(r.results.length <= limit);
		got.push(...r.results);
		if (!r.next) return got;
		before = JSON.parse(JSON.stringify(r.next)); // as it travels to the browser and back
	}
	assert.fail("never ends");
}
const want = (pred) => Array.from({ length: N }, (_, k) => k + 1).filter(pred).map((i) => "m" + i).sort();
async function check(s, parts = true) {
	for (const [o, pred] of [
		[{ query: "gline", part: "text" }, (i) => i % 4 === 0],
		[{ query: "gline", part: "text", net: "n", buf: "#b" }, (i) => i % 4 === 0],
		[{ query: "hi", part: "text", net: "n", buf: "#a" }, (i) => i % 2 === 1],
		[{ query: "from:bob", part: "text" }, (i) => i % 3 === 0],
		[{ query: "from:bob", part: "text", net: "n", buf: "#a" }, (i) => i % 3 === 0 && i % 2 === 1],
		[{ query: "from:bob gline", part: "text" }, (i) => i % 12 === 0],
		...(parts ? [[{ query: "amy", part: "names" }, (i) => i % 3 !== 0], [{ query: "amy", part: "names", net: "n", buf: "#a" }, (i) => i % 3 !== 0 && i % 2 === 1]] : []),
	]) {
		const got = await pages(s, o);
		assert.deepEqual(got.map((r) => r.msg.id).sort(), want(pred), JSON.stringify(o));
		assert.ok(got.every((r, i) => !i || r.msg.time <= got[i - 1].msg.time), "newest first throughout");
	}
}

test("in memory, without and with the indexes", async () => {
	const s = new MessageStore(":memory:");
	fill(s);
	await check(s);
	s.buildIndexes();
	await check(s);
});

test("encrypted history", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sp-"));
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	s.setCrypto(new HX.HistoryCrypto({ mode: "server", serverKey: HX.loadServerKey(path.join(dir, "history.key"), { create: true }) }));
	fill(s);
	await check(s, false);
	fs.rmSync(dir, { recursive: true, force: true });
});

test("on disk, through the search thread", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sp-"));
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	fill(s);
	for (const indexed of [false, true]) {
		if (indexed) s.buildIndexes();
		for (const o of [{}, { net: "n", buf: "#b" }]) {
			const got = await pages(s, { query: "gline", part: "text", ...o }, 200);
			assert.deepEqual(got.map((r) => r.msg.id).sort(), want((i) => i % 4 === 0));
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

test("a search that ran out of time can go on from there; one from before the name index can't", async () => {
	const s = new MessageStore(":memory:");
	fill(s);
	const q = { uid: "u", where: "m.uid = ?", params: ["u"], limit: 10_000, slice: 500 };
	const first = await s.scanNewest({ ...q, deadlineMs: -1 });
	assert.equal(first.complete, false);
	const rest = await s.scanNewest({ ...q, before: first.next.id });
	assert.equal(first.results.length + rest.results.length, N);
	s.buildIndexes();
	assert.deepEqual(await s.searchParts("u", { query: "amy", part: "names", before: { id: 50 } }), { results: [], complete: false });
});

test("thousands of lines in one moment don't hold up the pages", async () => {
	const s = new MessageStore(":memory:");
	s.db.exec("BEGIN");
	for (let i = 0; i < SKIP_MAX + 2000; i++) s.insert("u", "n", "#a", { id: "t" + i, time: 2000, type: "message", nick: "bob", text: "x" });
	s.insert("u", "n", "#a", { id: "old", time: 1000, type: "message", nick: "bob", text: "x" });
	s.db.exec("COMMIT");
	s.buildIndexes();
	assert.equal((await pages(s, { query: "bob", part: "names" }, 500)).at(-1).msg.id, "old");
});

test("the search window asks for older pages with the words it started with", () => {
	const modal = readFileSync(new URL("../client/src/components/SearchModal.vue", import.meta.url), "utf8");
	assert.match(modal, /before: p\.next, query, /);
	assert.doesNotMatch(modal, /slice\(0, 200\)/);
});
