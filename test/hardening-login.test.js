// Hardening from a maintainer's review: login limits, proxy headers, private-network IRC servers, raw log masking.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { hashPassword, verifyPassword, RateLimiter, limiterKey, dummyHash } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("IPv6 clients are limited by /64, not by address", () => {
	assert.equal(limiterKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), limiterKey("2001:db8:1:2::1"));
	assert.notEqual(limiterKey("2001:db8:1:2::1"), limiterKey("2001:db8:1:3::1"));
	assert.equal(limiterKey("2001:DB8:0001:0002::5"), limiterKey("2001:db8:1:2:0:0:0:9"));
	assert.equal(limiterKey("::ffff:203.0.113.7"), "203.0.113.7");
	assert.equal(limiterKey("203.0.113.7"), "203.0.113.7");
});

test("a full rate-limit table forgets the oldest entries, not everyone", () => {
	const rl = new RateLimiter(2, 60_000, 50);
	for (let i = 0; i < 3; i++) rl.hit("attacker");
	assert.equal(rl.blocked("attacker"), true);
	for (let i = 0; i < 200; i++) {
		rl.hit("ip-" + i);
		rl.hit("attacker"); // still active: stays fresh
	}
	assert.ok(rl.hits.size <= 50, "bounded");
	assert.equal(rl.blocked("attacker"), true, "an active attacker is not forgotten when the table fills");
});

test("an unknown user is checked against a dummy hash, like a wrong password", () => {
	assert.equal(verifyPassword("anything", dummyHash()), false);
	assert.equal(dummyHash(), dummyHash());
});

async function server(extra = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-login-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const s = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, ...extra });
	const { port } = await s.listen();
	return { s, url: `http://127.0.0.1:${port}` };
}
const login = (url, user, pw, ip) =>
	fetch(url + "/api/login", { method: "POST", headers: ip ? { "x-forwarded-for": ip } : {}, body: JSON.stringify({ username: user, password: pw }) });

test("wrong passwords are counted per account, so many addresses don't help", async () => {
	const { s, url } = await server({ trustProxy: true });
	try {
		let last;
		for (let i = 0; i < 30; i++) last = (await login(url, "alice", "bad" + i, `198.51.100.${i + 1}`)).status;
		assert.equal(last, 401, "30 wrong guesses are still answered normally");
		assert.equal((await login(url, "alice", "bad", "198.51.100.200")).status, 429, "the 31st is refused");
		assert.equal((await login(url, "alice", "pw", "198.51.100.201")).status, 429, "even the right password, until the window passes");
		// An unknown name behaves the same way: nothing tells it apart
		for (let i = 0; i < 30; i++) await login(url, "nobody", "x", `198.51.100.${i + 1}`);
		assert.equal((await login(url, "nobody", "x", "198.51.100.210")).status, 429);
	} finally {
		await s.close();
	}
});

test("X-Forwarded-For is believed only from a trusted proxy", async () => {
	const { s, url } = await server({ trustProxy: true, trustedProxies: ["10.0.0.0/8"] });
	try {
		// We connect from 127.0.0.1, which is not in the list: the header is ignored, so all attempts are one address
		let last;
		for (let i = 0; i < 11; i++) last = (await login(url, "u" + i, "x", `198.51.100.${i + 1}`)).status;
		assert.equal(last, 429, "one address, however many headers");
	} finally {
		await s.close();
	}
	const t = await server({ trustProxy: true });
	try {
		assert.equal(t.s.proxyTrusted("127.0.0.1"), true, "this machine by default");
		assert.equal(t.s.proxyTrusted("::1"), true);
		assert.equal(t.s.proxyTrusted("203.0.113.5"), false);
		t.s.config.trustedProxies = ["203.0.113.0/24", "2001:db8::/32"];
		assert.equal(t.s.proxyTrusted("203.0.113.5"), true);
		assert.equal(t.s.proxyTrusted("2001:db8::7"), true);
		assert.equal(t.s.proxyTrusted("127.0.0.1"), false);
	} finally {
		await t.s.close();
	}
});

test("users can't point an IRC server at this machine unless the administrator allows it", async () => {
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const mk = (server) => {
		const s = { username: "u", store: null, settings: {}, server, networks: new Map(), broadcast() {}, save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {} };
		return new Network(s, { name: "Mine", host: "127.0.0.1", port, tls: false, nick: "u" });
	};
	const base = { webircFor: () => null, avatarUrl: (u) => u };
	delete process.env.ORIVEL_ALLOW_PRIVATE_SERVERS; // the suite sets it for the other tests
	const refused = mk({ ...base, config: { defaultNetwork: { host: "irc.libera.chat" }, presets: [] } });
	assert.equal(refused.allowsPrivateServers(), false);
	assert.equal(mk({ ...base, config: { allowPrivateServers: true } }).allowsPrivateServers(), true);
	assert.equal(mk({ ...base, config: { defaultNetwork: { host: "127.0.0.1" } } }).allowsPrivateServers(), true, "the administrator chose it");
	assert.equal(mk({ ...base, config: { presets: [{ host: "127.0.0.1" }] } }).allowsPrivateServers(), true);
	// A personal install (one account) and administrators' own accounts are not the threat: they just work
	const alone = mk({ ...base, sessions: new Map([["u", {}]]), config: { defaultNetwork: { host: "irc.libera.chat" } } });
	assert.equal(alone.allowsPrivateServers(), true, "the only account on the installation");
	const crowd = mk({ ...base, sessions: new Map([["u", {}], ["v", {}]]), config: { defaultNetwork: { host: "irc.libera.chat" } } });
	assert.equal(crowd.allowsPrivateServers(), false, "several accounts, not an administrator");
	const adm = mk({ ...base, sessions: new Map([["u", {}], ["v", {}]]), config: { admins: ["U"], defaultNetwork: { host: "irc.libera.chat" } } });
	assert.equal(adm.allowsPrivateServers(), true, "listed in admins");
	// The connection itself is refused (a literal address skips DNS, so this is checked separately)
	const { IrcConnection } = await import("../server/irc/connection.js");
	const c = new IrcConnection({ host: "127.0.0.1", port, tls: false, nick: "u", allowPrivate: false, autoReconnect: true });
	const refusals = [];
	const retries = [];
	c.on("refused", (r) => refusals.push(r));
	c.on("reconnecting", (r) => retries.push(r));
	c.on("socket-error", () => {});
	c.connect();
	await wait(600);
	assert.equal(refusals.length, 1, "told it was refused");
	assert.equal(refusals[0].final, true, "and that it is final");
	assert.equal(retries.length, 0, "no retry with back-off");
	c.quit();
	assert.equal(ircd.received.length, 0, "nothing reached the server");
	// The same connection without the guard does reach it
	const open = new IrcConnection({ host: "127.0.0.1", port, tls: false, nick: "u", autoReconnect: false });
	open.connect();
	await ircd.waitFor((m) => m.command === "CAP");
	open.quit();
	await ircd.close();
});

test("the raw log hides what is sent to services, however it is typed", async () => {
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const lines = [];
	const store = new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-raw-")), "m.sqlite"));
	const s = { username: "u", store, settings: {}, server: { webircFor: () => null, avatarUrl: (u) => u }, networks: new Map(), broadcast() {}, save() {}, saveSoon() {}, raw: (_id, dir, l) => lines.push(l), hasClients: () => true, notifyHighlight() {} };
	const n = new Network(s, { name: "N", host: "127.0.0.1", port, tls: false, nick: "u" });
	n.oper = true;
	n.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		n.conn.raw("PRIVMSG", ["NickServ", "IDENTIFY hunter2"]);
		n.conn.raw("PRIVMSG", ["nickserv", "REGISTER hunter3 a@b.c"]);
		n.conn.raw("NOTICE", ["ChanServ", "IDENTIFY #c hunter4"]);
		n.conn.raw("PRIVMSG", ["#chan", "hello there"]);
		await wait();
		const all = lines.join("\n");
		assert.ok(!/hunter/.test(all), "no password in the raw log");
		assert.ok(/PRIVMSG NickServ :\*{6}/.test(all));
		assert.ok(/hello there/.test(all), "ordinary lines still show");
	} finally {
		n.disconnect();
		await ircd.close();
	}
});
