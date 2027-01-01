// A big history must never freeze the server: lists that look across all of a user's history (mentions,
// links, from:/text search) are read in slices that let everything else run in between, and use indexes
// built at startup once they exist. (A 12.8M-row history froze a live server for ten minutes.)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";

function filled(n, file = ":memory:") {
	const s = new MessageStore(file);
	s.db.exec("BEGIN");
	for (let i = 1; i <= n; i++) {
		s.insert("u", "n", "#c" + (i % 7), {
			id: "m" + i,
			time: 1_600_000_000_000 + i * 1000,
			type: "message",
			nick: "nick" + (i % 9),
			text: `line ${i}` + (i % 997 === 0 ? " https://example.com" : "") + (i % 1301 === 0 ? " findme" : ""),
			highlight: i % 1501 === 0,
		});
		if (i % 2 === 0) s.insert("other", "n", "#c", { id: "o" + i, time: 1_600_000_000_000 + i * 1000, type: "message", nick: "x", text: "findme https://x.example", highlight: true });
	}
	s.db.exec("COMMIT");
	return s;
}
const ids = (r) => r.map((x) => x.msg.id);
const expect = (n, pred) => Array.from({ length: n }, (_, k) => n - k).filter(pred).map((i) => "m" + i);

test("results are the same with and without the indexes, newest first, never another user's", async () => {
	const s = filled(30_000);
	const plain = { mentions: ids(await s.mentions("u", 500)), links: ids(await s.withLinks("u", { limit: 500 })), search: ids(await s.search("u", { query: "findme", limit: 500 })), from: ids(await s.search("u", { query: "from:nick4", limit: 50 })) };
	assert.deepEqual(plain.mentions, expect(30_000, (i) => i % 1501 === 0));
	assert.deepEqual(plain.links, expect(30_000, (i) => i % 997 === 0));
	assert.deepEqual(plain.search, expect(30_000, (i) => i % 1301 === 0));
	assert.deepEqual(plain.from, expect(30_000, (i) => i % 9 === 4).slice(0, 50));
	s.buildIndexes();
	assert.ok(s.hasIndex("messages_mentions") && s.hasIndex("messages_linked"));
	assert.deepEqual(ids(await s.mentions("u", 500)), plain.mentions);
	assert.deepEqual(ids(await s.withLinks("u", { limit: 500 })), plain.links);
	assert.deepEqual(ids(await s.search("u", { query: "findme", limit: 500 })), plain.search);
	assert.deepEqual(ids(await s.search("u", { query: "from:nick4", limit: 50 })), plain.from);
	// the lists really use them
	const seen = [];
	const prepare = s.db.prepare.bind(s.db);
	s.db.prepare = (sql) => (seen.push(sql), prepare(sql));
	await s.mentions("u", 5);
	await s.withLinks("u", { limit: 5 });
	s.db.prepare = prepare;
	const plans = seen.filter((q) => q.startsWith("SELECT data")).map((q) => prepare("EXPLAIN QUERY PLAN " + q).all("u", 5).map((r) => r.detail).join(" "));
	assert.match(plans[0], /messages_mentions/);
	assert.match(plans[1], /messages_linked/);
});

test("a scan across a big history lets the event loop run between slices", async () => {
	const s = filled(60_000);
	// Counted with setImmediate, the same queue the scan yields through, so it doesn't depend on how fast
	// the machine is: each time the scan hands over, this runs once.
	let turns = 0;
	let running = true;
	const spin = () => running && (turns++, setImmediate(spin));
	setImmediate(spin);
	const r = await s.search("u", { query: "nothing-matches-this", limit: 10 });
	const plain = await s.scanNewest({ uid: "u", where: "m.uid = ? AND m.text LIKE '%never%'", params: ["u"], limit: 10, slice: 5000 });
	running = false;
	assert.equal(r.length, 0);
	assert.equal(plain.results.length, 0);
	assert.ok(turns >= 15, `other work ran ${turns} times during the scans`); // 90,000 rows in slices of 5,000, twice
});

test("a scan stops at its deadline and says it's incomplete", async () => {
	const s = filled(40_000);
	const r = await s.scanNewest({ uid: "u", where: "m.uid = ? AND m.text LIKE '%never%'", params: ["u"], limit: 10, deadlineMs: 0, slice: 1000 });
	assert.equal(r.complete, false);
	const all = await s.scanNewest({ uid: "u", where: "m.uid = ? AND m.text LIKE '%never%'", params: ["u"], limit: 10 });
	assert.equal(all.complete, true);
});

test("a slice only reads its own rows, whatever the scan filters on", () => {
	const s = filled(10);
	const seen = [];
	const prepare = s.db.prepare.bind(s.db);
	s.db.prepare = (sql) => (seen.push(sql), prepare(sql));
	s.scanNewest({ uid: "u", where: "m.uid = ? AND m.net = ? AND m.buf = ?", params: ["u", "n", "#c1"], limit: 10 });
	const plan = prepare("EXPLAIN QUERY PLAN " + seen[0]).all(0, 5000, "u", "n", "#c1", 10).map((r) => r.detail).join(" ");
	assert.match(plan, /INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/); // not messages_buf_time: that reads the whole account
});

test("searching one window gives the same answers with the indexes, without reading other windows' lines", async () => {
	const s = filled(30_000);
	const ask = async () => {
		const out = {};
		for (const [k, o] of Object.entries({
			word: { query: "findme", net: "n", buf: "#c3" },
			name: { query: "nick4", net: "n", buf: "#c3" },
			prefix: { query: "nick", net: "n", buf: "#c3", limit: 50 },
			net: { query: "NICK4", net: "n" },
			from: { query: "from:nick4", net: "n", buf: "#c3" },
			both: { query: "from:nick4 line", net: "n", buf: "#c3" },
			nobody: { query: "zzq", net: "n", buf: "#c3" },
		})) out[k] = ids(await s.search("u", { limit: 500, ...o }));
		return out;
	};
	const plain = await ask();
	assert.deepEqual(plain.word, expect(30_000, (i) => i % 1301 === 0 && i % 7 === 3));
	assert.deepEqual(plain.name, expect(30_000, (i) => i % 9 === 4 && i % 7 === 3).slice(0, 500));
	assert.deepEqual(plain.nobody, []);
	s.buildIndexes();
	assert.ok(s.hasIndex("messages_nick") && s.hasIndex("messages_window"));
	const seen = [];
	const prepare = s.db.prepare.bind(s.db);
	s.db.prepare = (sql) => (seen.push(sql), prepare(sql));
	assert.deepEqual(await ask(), plain);
	s.db.prepare = prepare;
	const text = await s.searchParts("u", { query: "nick4", part: "text" });
	assert.deepEqual(text, { results: [], complete: true });
	assert.equal((await s.searchParts("u", { query: "nick4", part: "names", limit: 9 })).results.length, 9);
});

test("a nick with a huge history elsewhere is looked up in steps, and lines sharing a time aren't lost", async () => {
	const s = new MessageStore(":memory:");
	s.db.exec("BEGIN");
	for (let i = 0; i < 50_000; i++) s.insert("u", "n", i % 10_000 === 5 ? "#rare" : "#busy", { id: "m" + i, time: 1000 + (i < 45_000 ? Math.floor(i / 25_000) : i), type: "message", nick: "Service", text: "x" });
	s.db.exec("COMMIT");
	s.buildIndexes();
	const r = await s.searchParts("u", { query: "service", net: "n", buf: "#rare", part: "names" });
	assert.equal(r.complete, true);
	assert.deepEqual(ids(r.results).sort(), ["m10005", "m20005", "m30005", "m40005", "m5"]);
});

test("a history on disk is searched once, in a thread, with the same answers", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-search-"));
	const s = filled(20_000, path.join(dir, "messages.sqlite"));
	s.scanNewest = () => assert.fail("searched in slices");
	const word = expect(20_000, (i) => i % 1301 === 0);
	const inWindow = expect(20_000, (i) => i % 1301 === 0 && i % 7 === 3);
	const ask = (o) => s.searchParts("u", { part: "text", limit: 500, ...o });
	for (const indexed of [false, true]) {
		if (indexed) s.buildIndexes();
		const all = await ask({ query: "findme" });
		assert.deepEqual([ids(all.results), all.complete], [word, true]);
		assert.deepEqual(ids((await ask({ query: "findme", net: "n", buf: "#c3" })).results), inWindow);
		assert.deepEqual(ids((await ask({ query: "line", limit: 5 })).results), ["m20000", "m19999", "m19998", "m19997", "m19996"]);
	}
	const plan = s.db.prepare("EXPLAIN QUERY PLAN SELECT m.data FROM messages_fts f CROSS JOIN messages m INDEXED BY messages_window ON m.id = f.rowid WHERE messages_fts MATCH ? AND m.uid = ? AND m.net = ? AND m.buf = ? ORDER BY f.rowid DESC LIMIT ?").all("x", "u", "n", "#c3", 5).map((r) => r.detail).join(" ");
	assert.match(plan, /messages_window \(uid=\? AND net=\? AND buf=\? AND rowid=\?\)/);
	// written just now: found straight away
	s.insert("u", "n", "#c3", { id: "new", time: 1_700_000_000_000, type: "message", nick: "a", text: "brandnew" });
	assert.deepEqual(ids((await ask({ query: "brandnew" })).results), ["new"]);
	assert.equal((await ask({ query: "line", stale: () => true })).complete, false);
	assert.equal(s.activeSearches, 0);
	s.db.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

test("a search nobody waits for any more stops", async () => {
	const s = filled(40_000);
	let asked = 0;
	const r = await s.searchParts("u", { query: "zzq", part: "names", stale: () => ++asked > 1 });
	assert.deepEqual(r, { results: [], complete: false });
	assert.equal(asked, 2);
	assert.equal(s.activeScans, 0);
});
