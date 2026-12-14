import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ZipWriter, exportUserZip, friendlyName, readableLine } from "../server/userzip.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "userzip-"));

function unzipList(file) {
	const r = spawnSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);bad=z.testzip();print(bad or 'OK');print('\\n'.join(z.namelist()))", file], { encoding: "utf8" });
	return r.stdout.trim().split("\n");
}

test("the zip writer makes a valid archive", async () => {
	const out = [];
	const z = new ZipWriter(async (b) => out.push(b));
	await z.add("a/one.txt", ["hello ", "world"]);
	await z.add("a/one.txt", ["same name"]);
	await z.add("é ü.txt", [Buffer.alloc(100000, "x")]);
	await z.finish();
	const f = path.join(tmp(), "t.zip");
	fs.writeFileSync(f, Buffer.concat(out));
	const [ok, ...names] = unzipList(f);
	assert.equal(ok, "OK");
	assert.deepEqual(names, ["a/one.txt", "a/one (2).txt", "é ü.txt"]);
});

test("names are safe but readable; times are readable", () => {
	assert.equal(friendlyName("#chan:name/../x"), "#chan_name_.._x");
	assert.equal(friendlyName(".."), "unnamed");
	assert.match(readableLine({ time: Date.UTC(2026, 11, 14, 10, 30, 5, 123), type: "message", nick: "bob", text: "hi" }), /^\[2026-12-14 10:30:05\] <bob> hi\n$/);
});

test("export: conversations by network, uploaded files, linked files, no secrets", async () => {
	const uploads = tmp();
	fs.mkdirSync(path.join(uploads, "AAAAAAAAAAAAAAAA"));
	fs.writeFileSync(path.join(uploads, "AAAAAAAAAAAAAAAA", "mine.png"), "png");
	fs.mkdirSync(path.join(uploads, "BBBBBBBBBBBBBBBB"));
	fs.writeFileSync(path.join(uploads, "BBBBBBBBBBBBBBBB", "theirs.jpg"), "jpg");
	const msgs = {
		"#room": [{ id: "1", time: 1000, type: "message", nick: "a", text: "see https://x.example/uploads/BBBBBBBBBBBBBBBB/theirs.jpg" }],
		bob: [{ id: "2", time: 2000, type: "message", nick: "bob", text: "hello" }, { id: "3", time: 2000, type: "action", nick: "bob", text: "waves" }],
		"*server*": [{ id: "4", time: 3000, type: "info", text: "welcome" }],
	};
	const store = {
		bufferKeys: () => Object.keys(msgs),
		from: (uid, net, buf, t, limit) => msgs[buf].filter((m) => m.time >= t).slice(0, limit).map((msg) => ({ msg })),
	};
	const session = { username: "u", data: { networks: [{ id: "n1", name: "Net: One" }], uploads: [{ id: "AAAAAAAAAAAAAAAA", name: "mine.png" }], password: "secret", tokens: [{ hash: "x" }] } };
	const out = [];
	const r = await exportUserZip({ session, store, uploadsDir: uploads, write: async (b) => out.push(b) });
	assert.deepEqual(r, { chats: 3, messages: 4, files: 2 });
	const f = path.join(tmp(), "e.zip");
	fs.writeFileSync(f, Buffer.concat(out));
	const [ok, ...names] = unzipList(f);
	assert.equal(ok, "OK");
	for (const n of ["Net_ One/Channels/#room.txt", "Net_ One/Direct messages/bob.txt", "Net_ One/Server messages.txt", "Files/Your uploads/mine.png", "Files/From chats/theirs.jpg", "README.txt", "index.html"]) assert.ok(names.includes(n), n + " in " + names.join(", "));
});

test("GET /api/export-data: a signed-in account gets its zip; others are refused", async () => {
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const { hashPassword } = await import("../server/auth.js");
	const { UserSession } = await import("../server/session.js");
	const home = tmp();
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	UserSession.create(path.join(home, "users"), "tester", hashPassword("s3cret!"));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	try {
		assert.equal((await fetch(base + "/api/export-data")).status, 401);
		const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "tester", password: "s3cret!" }) });
		const cookie = login.headers.get("set-cookie").split(";")[0];
		assert.equal((await fetch(base + "/api/export-data", { headers: { cookie, "sec-fetch-site": "cross-site" } })).status, 401);
		const r = await fetch(base + "/api/export-data", { headers: { cookie } });
		assert.equal(r.status, 200);
		assert.equal(r.headers.get("content-type"), "application/zip");
		assert.match(r.headers.get("content-disposition"), /^attachment; filename="Orivel-data-tester-\d{4}-\d\d-\d\d\.zip"$/);
		const f = path.join(tmp(), "d.zip");
		fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
		const [ok, ...names] = unzipList(f);
		assert.equal(ok, "OK");
		assert.deepEqual(names.sort(), ["README.txt", "index.html"]);
	} finally {
		await server.close?.();
	}
});

test("ZIP64 structures are valid (forced on a small archive)", async () => {
	const out = [];
	const z = new ZipWriter(async (b) => out.push(b), { forceZip64: true });
	await z.add("x/a.txt", ["alpha"]);
	await z.add("b.txt", [Buffer.alloc(50000, "b")]);
	await z.finish();
	const f = path.join(tmp(), "z64.zip");
	fs.writeFileSync(f, Buffer.concat(out));
	const r = spawnSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip());print(z.read('x/a.txt').decode(), len(z.read('b.txt')))", f], { encoding: "utf8" });
	assert.equal(r.stdout.trim(), "None\nalpha 50000", r.stderr);
});
