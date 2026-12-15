import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { exportLoungeZip, mergeStreams } from "../server/lounge-export.js";

async function* from(list) {
	yield* list;
}

test("merging two logs keeps order and drops what's in both", async () => {
	const a = [{ time: 1, type: "message", nick: "a", text: "one" }, { time: 3, type: "message", nick: "a", text: "three" }];
	const b = [{ time: 1, type: "message", nick: "a", text: "one" }, { time: 2, type: "message", nick: "b", text: "two" }, { time: 3, type: "message", nick: "c", text: "three" }];
	const out = [];
	for await (const m of mergeStreams(from(a), from(b))) out.push(m.time + m.nick + m.text);
	assert.deepEqual(out, ["1aone", "2btwo", "3athree", "3cthree"]);
});

test("export of a The Lounge user: text logs + sqlite + linked uploads, one zip", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-"));
	const uuid = "abcdef12-3456-7890-abcd-ef1234567890";
	fs.mkdirSync(path.join(home, "users"));
	fs.writeFileSync(path.join(home, "users", "alice.json"), JSON.stringify({ networks: [{ name: "Libera", uuid, host: "irc.example.net" }], password: "$2a$secret" }));
	const logs = path.join(home, "logs", "alice");
	const folder = path.join(logs, `libera-${uuid.substring(7)}`);
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(path.join(folder, "#room.log"), "[2026-12-01T10:00:00.000Z] <bob> hello https://x.example/uploads/ab0123456789abcd/pic.png\n[2026-12-01T10:05:00.000Z] <alice> hi\n");
	const db = new DatabaseSync(path.join(home, "logs", "alice.sqlite3"));
	db.exec("CREATE TABLE messages (network TEXT, channel TEXT, time INTEGER, type TEXT, msg TEXT)");
	db.prepare("INSERT INTO messages VALUES (?,?,?,?,?)").run(uuid, "bob", Date.UTC(2026, 11, 2, 9), "message", JSON.stringify({ from: { nick: "bob" }, text: "a private word" }));
	db.prepare("INSERT INTO messages VALUES (?,?,?,?,?)").run(uuid, "#room", Date.UTC(2026, 11, 1, 10, 5), "message", JSON.stringify({ from: { nick: "alice" }, text: "hi" }));
	db.close();
	fs.mkdirSync(path.join(home, "uploads", "ab"), { recursive: true });
	fs.writeFileSync(path.join(home, "uploads", "ab", "ab0123456789abcd"), "PNGDATA"); // stored without a name
	fs.writeFileSync(path.join(home, "outside.txt"), "no");
	const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lz-")), "alice.zip");
	const r = await exportLoungeZip({ logsDir: logs, sqliteFile: path.join(home, "logs", "alice.sqlite3"), configFile: path.join(home, "users", "alice.json"), uploadsDir: path.join(home, "uploads"), out, who: "alice" });
	assert.deepEqual(r, { chats: 2, messages: 3, files: 1 }); // "hi" is in both sources: counted once
	const py = spawnSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip());print('\\n'.join(sorted(z.namelist())));print(z.read('Libera/Direct messages/bob.txt').decode());print(z.read('Libera/Channels/#room.txt').decode())", out], { encoding: "utf8" });
	assert.match(py.stdout, /^None\n/);
	for (const n of ["Libera/Channels/#room.txt", "Libera/Direct messages/bob.txt", "Files/From chats/pic.png", "README.txt", "index.html"]) assert.ok(py.stdout.includes(n), n);
	assert.match(py.stdout, /\[2026-12-02 09:00:00\] <bob> a private word/);
	assert.equal((py.stdout.match(/<alice> hi/g) || []).length, 1);
	assert.ok(!py.stdout.includes("secret"));
	assert.ok(fs.existsSync(out) && !fs.existsSync(out + ".part"));
});

test("log folders that match no configured network are each exported (no crash on the second)", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-lx2-"));
	fs.mkdirSync(path.join(home, "users"));
	fs.writeFileSync(path.join(home, "users", "az.json"), JSON.stringify({ networks: [{ name: "Current", uuid: "11111111-2222-3333-4444-555555555555", host: "irc.example.net" }] }));
	const logs = path.join(home, "logs", "az");
	for (const f of ["oldnet-aaaa1111-2222-3333-4444-666666666666", "another-bbbb1111-2222-3333-4444-777777777777"]) {
		fs.mkdirSync(path.join(logs, f), { recursive: true });
		fs.writeFileSync(path.join(logs, f, "#room.log"), "[2026-12-01T10:00:00.000Z] <bob> hello from " + f + "\n");
	}
	const out = path.join(home, "az.zip");
	const r = await exportLoungeZip({ logsDir: logs, sqliteFile: path.join(home, "logs", "az.sqlite3"), configFile: path.join(home, "users", "az.json"), out, who: "az" });
	assert.equal(r.messages, 2);
	assert.equal(r.chats, 2);
});
