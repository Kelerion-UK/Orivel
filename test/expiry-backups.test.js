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

test("the nightly snapshot finishes while another process keeps writing (26 Dec 2026: it looped for 6 hours)", async () => {
	const { DatabaseSync } = await import("node:sqlite");
	const { spawn } = await import("node:child_process");
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const { snapshotDb } = await import("../server/util.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-snap-"));
	const src = path.join(dir, "messages.sqlite");
	const db = new DatabaseSync(src);
	db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)");
	const ins = db.prepare("INSERT INTO t(v) VALUES (?)");
	db.exec("BEGIN");
	for (let i = 0; i < 40000; i++) ins.run("y".repeat(150));
	db.exec("COMMIT");
	db.close();
	// Another process writing every few milliseconds, the way the server stores messages.
	const writer = spawn(process.execPath, ["-e", `const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(${JSON.stringify(src)}); const i = d.prepare("INSERT INTO t(v) VALUES ('x')"); process.stdout.write("go\\n"); setInterval(() => i.run(), 5);`], { stdio: ["ignore", "pipe", "inherit"] });
	try {
		await new Promise((ok) => writer.stdout.once("data", ok));
		await new Promise((ok) => setTimeout(ok, 50));
		const t = Date.now();
		await Promise.race([snapshotDb(src, path.join(dir, "copy.sqlite")), new Promise((_, no) => setTimeout(() => no(new Error("snapshot never finished")), 10000))]);
		assert.ok(Date.now() - t < 10000);
	} finally {
		writer.kill();
	}
	const copy = new DatabaseSync(path.join(dir, "copy.sqlite"), { readOnly: true });
	assert.equal(copy.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
	assert.ok(copy.prepare("SELECT count(*) n FROM t").get().n >= 40000);
	copy.close();
	fs.rmSync(dir, { recursive: true, force: true });
});
