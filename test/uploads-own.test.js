// Uploads are recorded per account, so people can see and delete their own (and only their own), and
// uploads.maxAgeDays removes old ones. Avatars are never touched by either.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword, hashToken } from "../server/auth.js";

async function setup(uploads = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-uploads-"));
	loadConfig(home);
	for (const u of ["alice", "bob"]) UserSession.create(path.join(home, "users"), u, hashPassword("pw-" + u));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, uploads: { enabled: true, ...uploads } });
	const { port } = await server.listen();
	for (const u of ["alice", "bob"]) server.sessions.get(u).data.tokens = [{ hash: hashToken("tok-" + u), created: Date.now() }];
	const upload = async (u, name, text) => {
		const r = await fetch(`http://127.0.0.1:${port}/api/upload`, { method: "POST", headers: { "X-Orivel-Token": "tok-" + u, "X-Filename": name }, body: text });
		assert.equal(r.status, 200);
		return r.json();
	};
	const get = (p) => fetch(`http://127.0.0.1:${port}${p}`);
	const ask = async (u, msg) => {
		let out;
		await server.sessions.get(u).onClientMessage({ send: (x) => (out = JSON.parse(x)), readyState: 1, tokenHash: hashToken("tok-" + u) }, { ...msg, reqId: "r1" });
		return out;
	};
	return { home, server, upload, get, ask };
}

test("people see and delete only their own uploads", async () => {
	const { server, upload, get, ask } = await setup();
	try {
		const a = await upload("alice", "notes.txt", "alice's notes");
		const b = await upload("bob", "bob.txt", "bob's file");
		const list = (await ask("alice", { t: "uploads" })).list;
		assert.deepEqual(list.map((u) => u.name), ["notes.txt"]);
		assert.equal(list[0].size, 13);
		const bobId = b.path.split("/")[2];
		assert.equal((await ask("alice", { t: "upload-delete", id: bobId })).removed, 0, "bob's upload isn't alice's to delete");
		assert.equal((await get(b.path)).status, 200);
		const r = await ask("alice", { t: "upload-delete", id: list[0].id });
		assert.equal(r.removed, 1);
		assert.deepEqual(r.list, []);
		assert.equal((await get(a.path)).status, 404, "the file is gone");
		assert.match((await get(b.path)).headers.get("cache-control"), /max-age=86400/);
	} finally {
		await server.close();
	}
});

test("uploads.maxAgeDays removes old uploads and never avatars", async () => {
	const { home, server, upload, ask } = await setup({ maxAgeDays: 30 });
	try {
		const old = await upload("alice", "old.txt", "old");
		const fresh = await upload("alice", "fresh.txt", "fresh");
		const dir = (p) => path.join(home, "uploads", p.split("/")[2]);
		const avatar = path.join(home, "uploads", "av-" + "a".repeat(22));
		fs.mkdirSync(avatar);
		fs.writeFileSync(path.join(avatar, "avatar.png"), "x");
		const longAgo = new Date(Date.now() - 31 * 86400_000);
		for (const d of [dir(old.path), avatar]) fs.utimesSync(d, longAgo, longAgo);
		assert.equal(server.pruneUploads(), 1);
		assert.ok(!fs.existsSync(dir(old.path)) && fs.existsSync(dir(fresh.path)) && fs.existsSync(avatar));
		assert.deepEqual((await ask("alice", { t: "uploads" })).list.map((u) => u.name), ["fresh.txt"], "the expired one drops off the list");
		assert.equal(server.deleteUpload("av-" + "a".repeat(22)), false, "an avatar folder is never deleted as an upload");
		assert.equal(server.deleteUpload("../users"), false);
	} finally {
		await server.close();
	}
});

test("guests can't list or delete uploads", async () => {
	const { server } = await setup();
	try {
		const src = fs.readFileSync(new URL("../server/session.js", import.meta.url), "utf8");
		const blocked = src.match(/const GUEST_BLOCKED = new Set\(\[([^\]]*)\]/)[1];
		assert.ok(blocked.includes('"uploads"') && blocked.includes('"upload-delete"'));
	} finally {
		await server.close();
	}
});
