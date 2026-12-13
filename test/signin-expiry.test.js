// A sign-in nobody has used for signIn.maxIdleDays (default 90) ends; a window that's open counts as use.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword, hashToken } from "../server/auth.js";

const DAY = 86400_000;

async function setup(extra = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-signin-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("pw-alice"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", ...extra });
	const { port } = await server.listen();
	const s = server.sessions.get("alice");
	const add = (token, ageDays, field = "lastUsed") => s.data.tokens.push({ hash: hashToken(token), created: Date.now() - 400 * DAY, [field]: Date.now() - ageDays * DAY });
	const me = (token) => fetch(`http://127.0.0.1:${port}/api/me`, { headers: { "X-Orivel-Token": token } }).then((r) => r.status);
	const has = (token) => s.data.tokens.some((t) => t.hash === hashToken(token));
	return { home, server, s, add, me, has };
}

test("a sign-in unused for 90 days is refused and removed; a recent one works", async () => {
	const { server, s, add, me, has } = await setup();
	try {
		s.data.tokens = [];
		add("old-token", 91);
		add("recent-token", 89);
		assert.equal(await me("recent-token"), 200);
		assert.equal(await me("old-token"), 401);
		assert.ok(!has("old-token"), "the idle sign-in is gone from the device list");
		assert.ok(has("recent-token"));
		const disk = JSON.parse(fs.readFileSync(s.file, "utf8"));
		assert.ok(!disk.tokens.some((t) => t.hash === hashToken("old-token")), "and from the user file");
	} finally {
		await server.close();
	}
});

test("a window open on an old sign-in keeps it; closing the window counts as use", async () => {
	const { server, s, add, me, has } = await setup();
	try {
		s.data.tokens = [];
		add("open-token", 200);
		const ws = { tokenHash: hashToken("open-token"), readyState: 1, send() {}, close() {} };
		s.sockets.add(ws);
		assert.equal(await me("open-token"), 200);
		s.detach(ws);
		assert.ok(s.data.tokens[0].lastUsed > Date.now() - 60_000, "closing the window recorded the use");
		assert.equal(await me("open-token"), 200, "used until a moment ago");
		assert.ok(has("open-token"));
	} finally {
		await server.close();
	}
});

test("maxIdleDays 0 keeps sign-ins forever; the sweep removes idle ones nobody tries", async () => {
	const forever = await setup({ signIn: { maxIdleDays: 0 } });
	try {
		forever.s.data.tokens = [];
		forever.add("ancient", 3000);
		assert.equal(await forever.me("ancient"), 200);
	} finally {
		await forever.server.close();
	}
	const { server, s, add, has } = await setup({ signIn: { maxIdleDays: 30 } });
	try {
		s.data.tokens = [];
		add("idle", 31);
		add("fresh", 1);
		add("never-used", 31, "created");
		delete s.data.tokens.at(-1).lastUsed;
		server.pruneIdleSignIns();
		assert.ok(!has("idle") && !has("never-used") && has("fresh"));
	} finally {
		await server.close();
	}
});
