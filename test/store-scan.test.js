// A big history must never freeze the server: lists that look across all of a user's history (mentions,
// links, from:/text search) are read in slices that let everything else run in between, and use indexes
// built at startup once they exist. (A 12.8M-row history froze a live server for ten minutes.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageStore } from "../server/storage.js";

function filled(n) {
	const s = new MessageStore(":memory:");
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
