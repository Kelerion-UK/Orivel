// `orivel del --purge` removes what it says: history rows, text logs and the user's avatars, with Orivel running
// or stopped, and nothing of anyone else's.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MessageStore } from "../server/storage.js";

const cli = new URL("../bin/orivel.js", import.meta.url).pathname;

async function setup() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-purge-"));
	loadConfig(home);
	for (const u of ["alice", "bob", ".x", "_x"]) UserSession.create(path.join(home, "users"), u, hashPassword("pw-" + u));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
	await server.listen();
	try {
		return await fill(home, server);
	} catch (e) {
		await server.close().catch(() => {});
		throw e;
	}
}

async function fill(home, server) {
	const avatars = {};
	for (const u of ["alice", "bob"]) {
		const s = server.sessions.get(u);
		await s.onClientMessage({ send() {}, readyState: 1 }, { t: "network-add", config: { name: "net", host: "irc.invalid", port: 6697, nick: u } });
		const net = [...s.networks.values()][0];
		net.disconnect?.();
		const t = Date.now();
		server.store.insert(u, net.id, "#chan", { id: "m-" + u, time: t, type: "message", nick: "z", text: "hello " + u });
		server.textlog.write(u, net.config.logFolder || "net", "#chan", { time: t, type: "message", nick: "z", text: "hello " + u });
		avatars[u] = path.join(home, "uploads", server.avatarDir(net));
		fs.mkdirSync(avatars[u], { recursive: true });
		fs.writeFileSync(path.join(avatars[u], "avatar.png"), "x");
	}
	server.textlog.write(".x", "net", "#c", { time: Date.now(), type: "message", nick: "z", text: "shared folder" });
	await new Promise((r) => setTimeout(r, 100));
	server.textlog.closeAll();
	return { home, server, avatars, logs: (u) => path.join(home, "logs", u) };
}

test("purge with Orivel running: history, text logs and avatars go; other users' stay", async () => {
	const { home, server, avatars, logs } = await setup();
	try {
		assert.ok(fs.existsSync(logs("alice")) && fs.existsSync(avatars.alice));
		server.removeUser("alice", { purge: true });
		assert.ok(!fs.existsSync(logs("alice")), "alice's text logs removed");
		assert.ok(!fs.existsSync(avatars.alice), "alice's avatar removed");
		assert.equal((await server.store.search("alice", { query: "hello" })).length, 0, "alice's history removed");
		assert.ok(fs.existsSync(logs("bob")) && fs.existsSync(avatars.bob), "bob untouched");
		assert.equal((await server.store.search("bob", { query: "hello" })).length, 1);
		// ".x" writes to logs/_x, which "_x" also uses: left alone
		server.removeUser(".x", { purge: true });
		assert.ok(fs.existsSync(logs("_x")), "a folder another account shares is kept");
		// without --purge everything stays
		server.removeUser("bob");
		assert.ok(fs.existsSync(logs("bob")) && fs.existsSync(avatars.bob));
	} finally {
		await server.close().catch(() => {});
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("purge with Orivel stopped (the CLI's own path) removes the same things", async () => {
	const { home, server, avatars, logs } = await setup();
	await server.close();
	try {
		const r = spawnSync(process.execPath, [cli, "del", "alice", "--purge", "--yes"], { encoding: "utf8", env: { ...process.env, ORIVEL_HOME: home } });
		assert.equal(r.status, 0, r.stderr + r.stdout);
		assert.ok(!fs.existsSync(path.join(home, "users", "alice.json")));
		assert.ok(!fs.existsSync(logs("alice")), "text logs removed");
		assert.ok(!fs.existsSync(avatars.alice), "avatar removed");
		assert.ok(fs.existsSync(logs("bob")) && fs.existsSync(avatars.bob), "bob untouched");
		const store = new MessageStore(path.join(home, "messages.sqlite"));
		assert.equal((await store.search("alice", { query: "hello" })).length, 0);
		assert.equal((await store.search("bob", { query: "hello" })).length, 1);
		store.db.close();
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
});
