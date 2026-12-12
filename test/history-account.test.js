// "account" history encryption through the real server: the password creates the key at sign-in, history is
// readable while a window is connected, forgotten after the last one closes, and a signed-in browser brings
// it back without the password.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => {
	for (const end = Date.now() + ms; Date.now() < end; await wait(40)) if (await fn()) return true;
	return false;
};
const MARK = "quokka-" + Math.random().toString(36).slice(2);

async function setup(encrypt) {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hxe-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("correct horse"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel" }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, history: { encrypt, lockAfterSeconds: 0 } });
	const { port } = await server.listen();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
	await wait(200);
	ircd.send(":Kel!k@h JOIN #help");
	await wait(100);
	const login = async (password = "correct horse") => {
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password }) });
		return r.headers.get("set-cookie")?.split(";")[0];
	};
	const open = async (cookie) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
		const inbox = [];
		ws.on("message", (d) => inbox.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await until(() => inbox.some((m) => m.t === "init"));
		let n = 0;
		const ask = async (msg) => {
			const reqId = "r" + ++n;
			ws.send(JSON.stringify({ ...msg, reqId }));
			await until(() => inbox.some((m) => m.reqId === reqId));
			return inbox.find((m) => m.reqId === reqId);
		};
		const init = inbox.find((m) => m.t === "init");
		const texts = () => (init.messages["n1/#help"] || []).map((m) => m.text);
		return { ws, inbox, init, ask, texts, close: async () => (ws.close(), await wait(150)) };
	};
	const say = async (text) => {
		ircd.send(`:bob!b@h PRIVMSG #help :${text}`);
		await wait(120);
	};
	const disk = () => {
		server.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		return fs.readdirSync(home, { recursive: true }).filter((f) => fs.statSync(path.join(home, f)).isFile()).filter((f) => fs.readFileSync(path.join(home, f)).includes(Buffer.from(MARK)));
	};
	return { server, ircd, home, file, login, open, say, disk, stop: async () => (await server.close(), await ircd.close()) };
}

test("account mode: key made at sign-in, locked when away, unlocked by the signed-in browser", async () => {
	const t = await setup("account");
	try {
		await t.say(`before anyone signed in ${MARK}`);
		const cookie = await t.login();
		const stored = JSON.parse(fs.readFileSync(t.file, "utf8"));
		assert.ok(stored.historyKey?.pub, "key created with the password");
		assert.ok(!JSON.stringify(stored.historyKey).includes("PRIVATE"), "only wrapped");
		let a = await t.open(cookie);
		assert.equal(a.init.historyLock, null);
		assert.ok(a.texts().some((x) => x.includes("before anyone signed in")), "earlier history readable");
		await t.say(`while connected ${MARK}`);
		a.ws.send(JSON.stringify({ t: "draft", bufId: "n1/#help", text: `my draft ${MARK}` }));
		a.ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/#help", text: `/me typed ${MARK}` }));
		await wait(2400); // drafts are saved after a moment
		assert.ok((await a.ask({ t: "search", query: "connected" })).results.length >= 1);
		await a.close();
		assert.ok(await until(() => !t.server.historyCrypto.unlocked("alice")), "key forgotten after the last window");
		await t.say(`while away ${MARK} https://example.com`);
		assert.deepEqual(t.server.store.before("alice", "n1", "#help", Date.now() + 1000, 50), [], "the server can't read it now");
		assert.deepEqual(t.disk(), [], "no plain text anywhere in the data directory (database, user file, input history, logs)");

		a = await t.open(cookie); // same browser: no password needed
		assert.equal(a.init.historyLock, null);
		assert.ok(["before anyone", "while connected", "while away"].every((s) => a.texts().some((x) => x.includes(s))), a.texts().join(" | "));
		assert.equal(a.init.drafts["n1/#help"], `my draft ${MARK}`, "the draft came back");
		await a.close();
	} finally {
		await t.stop();
	}
});

test("account mode: a sign-in without the password asks for it; a password change keeps the history", async () => {
	const t = await setup("account");
	try {
		const first = await t.open(await t.login());
		await t.say(`secret plans ${MARK}`);
		assert.deepEqual(await first.ask({ t: "account", action: "password", password: "correct horse", next: "battery staple" }).then((r) => r.ok), true);
		await first.close();
		await until(() => !t.server.historyCrypto.unlocked("alice"));
		// A browser that is signed in but holds no copy of the key (a passkey sign-in, say)
		const cookie = await t.login("battery staple");
		const stored = JSON.parse(fs.readFileSync(t.file, "utf8"));
		stored.historyKey.devices = {};
		t.server.sessions.get("alice").data.historyKey.devices = {};
		await until(() => !t.server.historyCrypto.unlocked("alice"));
		t.server.historyCrypto.lock("alice");
		const b = await t.open(cookie);
		assert.equal(b.init.historyLock, "locked");
		assert.deepEqual(b.texts(), []);
		assert.equal((await b.ask({ t: "history-unlock", password: "correct horse" })).ok, false, "the old password no longer opens it");
		assert.equal((await b.ask({ t: "history-unlock", password: "battery staple" })).ok, true);
		assert.ok((await b.ask({ t: "search", query: "secret plans" })).results.length === 1);
		await b.close();
	} finally {
		await t.stop();
	}
});

test("first-time setup from the banner only accepts the account password", async () => {
	const t = await setup("account");
	try {
		// Signed in before encryption was on: a token, no password typed since
		const session = t.server.sessions.get("alice");
		const { newToken, hashToken } = await import("../server/auth.js");
		const token = newToken();
		session.data.tokens = [{ hash: hashToken(token), created: Date.now() }];
		session.save();
		const c = await t.open(`orivel_token=${token}`);
		assert.equal(c.init.historyLock, "enrol");
		const wrong = await c.ask({ t: "history-unlock", password: "corect horse" });
		assert.equal(wrong.ok, false);
		assert.equal(session.data.historyKey, undefined, "no key from a mistyped password");
		assert.equal((await c.ask({ t: "history-unlock", password: "correct horse" })).ok, true);
		assert.ok(session.data.historyKey?.pub);
		await c.close();
	} finally {
		await t.stop();
	}
});

test("server mode: encrypted on disk, readable without anyone signing in, text logs off", async () => {
	const t = await setup("server");
	try {
		await t.say(`kept under the server key ${MARK}`);
		assert.equal(t.server.textlog, null);
		assert.deepEqual(t.disk(), []);
		const c = await t.open(await t.login());
		assert.ok(c.texts().some((x) => x.includes("kept under the server key")));
		assert.equal(c.init.historyLock, null);
		assert.equal(JSON.parse(fs.readFileSync(t.file, "utf8")).historyKey, undefined, "no per-account key in this mode");
		await c.close();
	} finally {
		await t.stop();
	}
});

test("off by default, and a mistyped mode refuses to start", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hxo-"));
	const cfg = loadConfig(home);
	const server = new OrivelServer({ ...cfg, securityCheck: false });
	assert.equal(server.historyCrypto, null);
	assert.equal(fs.existsSync(path.join(home, "history.key")), false);
	assert.throws(() => new OrivelServer({ ...cfg, securityCheck: false, history: { encrypt: "acount" } }), /isn't "off", "server" or "account"/);
});

test("two first-time sign-ins at once share one key, and both browsers can open it", async () => {
	const t = await setup("account");
	try {
		await t.say(`before the key ${MARK}`);
		const [ca, cb] = await Promise.all([t.login(), t.login()]);
		const s = t.server.sessions.get("alice");
		const stored = JSON.parse(fs.readFileSync(t.file, "utf8"));
		assert.equal(Object.keys(stored.historyKey.devices || {}).length, 2, "one key, a copy for each browser");
		s.historyLock();
		assert.ok(!t.server.historyCrypto.unlocked("alice"));
		for (const cookie of [ca, cb]) {
			const w = await t.open(cookie);
			assert.equal(w.init.historyLock, null, "this browser's copy opens the key");
			assert.ok(w.texts().some((x) => x.includes("before the key")), "and the history sealed under it");
			await w.close();
			s.historyLock();
		}
	} finally {
		await t.stop();
	}
});

test("a sign-in whose page never connects doesn't leave the key unlocked", async () => {
	const t = await setup("account");
	try {
		await t.login(); // creates and unlocks the key over HTTP; no window ever attaches
		assert.ok(await until(() => !t.server.historyCrypto.unlocked("alice"), 2000), "forgotten after the grace period");
	} finally {
		await t.stop();
	}
});
