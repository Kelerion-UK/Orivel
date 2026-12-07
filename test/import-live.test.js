// The Lounge may still be running during an import: it writes with exclusive
// transactions and no busy timeout. The importer must wait it out, not fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { importTheLounge } from "../server/importers/thelounge.js";
import { makeLounge, LIBERA } from "./fixtures/make-thelounge.js";

test("imports while The Lounge keeps writing to (and locking) its database", { timeout: 120000 }, async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-live-"));
	const orivelHome = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-live-"));
	const { logs } = makeLounge(root);
	const file = path.join(root, "logs", "alice.sqlite3");
	// Add a big channel with the modern index so paging is exercised
	const db = new DatabaseSync(file);
	db.exec("CREATE INDEX IF NOT EXISTS network_channel_time ON messages (network, channel, time)");
	const ins = db.prepare("INSERT INTO messages(network, channel, time, type, msg) VALUES(?,?,?,?,?)");
	db.exec("BEGIN");
	for (let i = 0; i < 60000; i++) ins.run(LIBERA.uuid, "#busy", Date.UTC(2025, 0, 1) + i * 1000, "message", JSON.stringify({ from: { nick: "u" + (i % 50) }, text: "busy " + i }));
	db.exec("COMMIT");
	db.close();
	fs.mkdirSync(path.join(orivelHome, "users"));
	fs.writeFileSync(path.join(orivelHome, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));

	// A writer that behaves like The Lounge: BEGIN EXCLUSIVE, no busy timeout, sometimes slow.
	// It runs until the import is over (stop file), not for a fixed time, and records when each of
	// its commits happened, so what's checked doesn't depend on how fast this machine is.
	const readyFile = path.join(root, "writer.ready");
	const stopFile = path.join(root, "writer.stop");
	const writer = spawn(process.execPath, ["--no-warnings", "-e", `
		const fs = require("node:fs");
		const { DatabaseSync } = require("node:sqlite");
		const db = new DatabaseSync(${JSON.stringify(file)});
		const ins = db.prepare("INSERT INTO messages(network, channel, time, type, msg) VALUES(?,?,?,?,?)");
		const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		let ok = 0, failed = 0;
		const times = [];
		fs.writeFileSync(${JSON.stringify(readyFile)}, "");
		const cap = Date.now() + 90000; // never outlive a stuck test
		while (!fs.existsSync(${JSON.stringify(stopFile)}) && Date.now() < cap) {
			try {
				db.exec("BEGIN EXCLUSIVE TRANSACTION");
				ins.run(${JSON.stringify(LIBERA.uuid)}, "#live", Date.now(), "message", JSON.stringify({ from: { nick: "live" }, text: "x" }));
				sleep(Math.random() < 0.05 ? 800 : 5); // occasionally hold the lock for a while
				db.exec("COMMIT");
				ok++;
				times.push(Date.now());
			} catch (e) { failed++; try { db.exec("ROLLBACK"); } catch {} }
			sleep(10);
		}
		console.log(JSON.stringify({ ok, failed, times }));
	`], { stdio: ["ignore", "pipe", "inherit"] });
	let wout = "";
	writer.stdout.on("data", (d) => (wout += d));
	const writerDone = new Promise((r) => writer.on("exit", r));
	for (let i = 0; i < 300 && !fs.existsSync(readyFile); i++) await new Promise((r) => setTimeout(r, 50));
	assert.ok(fs.existsSync(readyFile), "the writer started");

	const started = Date.now();
	const t = await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome, orivelUser: "alice", log: () => {} });
	const finished = Date.now();
	fs.writeFileSync(stopFile, "");
	await writerDone;
	const w = JSON.parse(wout);
	const during = w.times.filter((x) => x >= started && x <= finished).length;
	assert.ok(t.imported >= 60000, "import completed despite the lock contention");
	// The importer must not lock The Lounge out: it kept committing throughout, and mostly succeeded.
	assert.ok(during >= 10, `the writer kept writing during the import (${during} commits)`);
	assert.ok(w.ok > w.failed, `the writer mostly got the lock (${w.ok} commits, ${w.failed} lock failures)`);
	// The Lounge has no busy timeout, so a few of *its* writes can still collide with our
	// short reads — that's why the docs say to stop The Lounge during the import.
	console.log(`# import took ${finished - started} ms; writer: ${during} commits during it, ${w.ok} in all, ${w.failed} lock failures`);
});
