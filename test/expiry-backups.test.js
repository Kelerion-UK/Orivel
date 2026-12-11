// Expiring old messages mustn't freeze a big server, and backup cleanup covers pre-rename names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageStore } from "../server/storage.js";
import { oldBackups } from "../server/util.js";

test("expiry removes only old messages, a slice at a time, letting other work run", async () => {
	const s = new MessageStore(":memory:");
	const now = Date.now();
	for (let i = 1; i <= 5000; i++) s.insert("u", "n", "#c", { id: "m" + i, time: i % 2 ? now - 40 * 86400_000 : now, type: "message", nick: "a", text: "word" + i });
	let ran = 0;
	setImmediate(() => ran++);
	const done = s.prune(30, { slice: 500 });
	assert.equal(await s.prune(30), 0, "never two at once");
	assert.equal(await done, 2500);
	assert.equal(ran, 1);
	assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, 2500);
	assert.equal((await s.search("u", { query: "word1001" })).length, 0, "gone from the search index too");
	assert.equal(await s.prune(0), 0);
});

test("the newest seven backups are kept, whichever name they have", () => {
	const names = [];
	for (let d = 1; d <= 7; d++) names.push(`lumen-backup-2026-12-0${d}-03-00-00.tar.gz`);
	for (let d = 8; d <= 11; d++) names.push(`orivel-backup-2026-12-${String(d).padStart(2, "0")}-03-00-00.tar.gz`);
	names.push("notes.txt", "orivel-backup-manual.tar.gz");
	assert.deepEqual(oldBackups(names.reverse()), [1, 2, 3, 4].map((d) => `lumen-backup-2026-12-0${d}-03-00-00.tar.gz`));
});
