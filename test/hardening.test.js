// Fixes from the guest-mode security review.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { OrivelServer, loadConfig } from "../server/index.js";
import { globToRegExp } from "../server/util.js";
import { ruleRegex, compileHighlighter } from "../server/highlight.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("a malformed cookie on a WebSocket upgrade is just refused (the server keeps running)", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-h1-"));
	loadConfig(home);
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	try {
		await new Promise((resolve) => {
			const s = net.connect(port, "127.0.0.1", () => s.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: a=%; orivel_token=%E0%A4%A\r\n\r\n`));
			s.on("data", () => {});
			s.on("close", resolve);
			s.on("error", resolve);
		});
		const r = await fetch(`http://127.0.0.1:${port}/api/health`);
		assert.equal(r.status, 200, "still up");
		const r2 = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { cookie: "orivel_token=%" } });
		assert.equal(r2.status, 401);
	} finally {
		await server.close();
	}
});

test("globs match without catastrophic backtracking", () => {
	const g = globToRegExp("*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b");
	const t0 = performance.now();
	assert.equal(g.test("a".repeat(200)), false);
	assert.ok(performance.now() - t0 < 50);
	assert.ok(globToRegExp("*Serv").test("NickServ"));
	assert.ok(globToRegExp("k?l!*@*.example.com").test("Kel!u@host.example.com"));
	assert.ok(!globToRegExp("*bot").test("robotic"));
	// A "*" in the text is just a character: it used to be taken as matching the pattern's "*" literally
	assert.ok(globToRegExp("*b").test("*xb"));
	assert.ok(globToRegExp("*!*@*").test("*nick!u@h"));
});

test("slow highlight regexes are refused; exceptions and wildcards stay fast", () => {
	assert.ok(ruleRegex({ pattern: "(a|a)*b", match: "regex" }).error);
	assert.ok(ruleRegex({ pattern: "(a+)+b", match: "regex" }).error);
	assert.ok(ruleRegex({ pattern: "orivel|irc", match: "regex" }).re);
	const hl = compileHighlighter({ rules: [{ pattern: "a*a*a*a*a*a*a*a*b", match: "word" }], exceptions: ["*a*a*a*a*a*a*a*a*a*a*b"], highlightNick: false });
	const t0 = performance.now();
	hl("a".repeat(400), { nick: "a".repeat(30), user: "a".repeat(10), host: "a".repeat(30) });
	hl("a".repeat(400) + " " + "a".repeat(30), { nick: "x" });
	assert.ok(performance.now() - t0 < 100, `took ${performance.now() - t0}ms`);
});

test("the WEBIRC password never reaches the raw log; reconnecting closes the old connection", async () => {
	const { Network } = await import("../server/network.js");
	const { MessageStore } = await import("../server/storage.js");
	const raws = [];
	const s = {
		username: "u",
		store: new MessageStore(":memory:"),
		settings: {},
		server: { avatarUrl: (x) => x, webircFor: () => ({ password: "s3cret", gateway: "orivel", hostname: "1.2.3.4", ip: "1.2.3.4" }) },
		broadcast() {},
		focus() {},
		save() {},
		saveSoon() {},
		raw: (id, dir, l) => raws.push(l),
		hasClients: () => true,
		notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const n = new Network(s, { id: "n", name: "X", host: "127.0.0.1", port, tls: false, nick: "Kel" });
	try {
		n.connect();
		await ircd.waitFor((m) => m.command === "WEBIRC");
		await wait(200);
		assert.ok(!raws.some((l) => l.includes("s3cret")), raws.find((l) => l.includes("WEBIRC")));
		assert.ok(raws.some((l) => /^WEBIRC \*+$/.test(l)));
		const first = n.conn.socket;
		n.connect();
		await wait(2500);
		assert.ok(first.destroyed, "the old connection is closed");
		assert.equal(ircd.clients.size, 1);
	} finally {
		n.disconnect();
		await ircd.close();
	}
});

test("wildcard highlight rules still work word by word", () => {
	const hl = compileHighlighter({ rules: [{ id: "w", pattern: "ori*", match: "word" }, { id: "a", pattern: "x*z", match: "anywhere" }], highlightNick: false });
	const hits = hl("Try Orivel, (orivels) or memorise; abxyzab"); // "memorise": ori inside a word, not a match
	assert.deepEqual(hits.map((h) => [h.ruleId, h.index, h.length]), [["w", 4, 6], ["w", 13, 7], ["a", 35, 7]]);
	assert.equal(hl("no match here").length, 0);
});

test("outgoing lines can't be split: tags escaped, CR/LF removed everywhere", async () => {
	const { serialize } = await import("../server/irc/parser.js");
	assert.equal(serialize("PING", ["x"], { label: "x KILL tester\r\nGLINE" }), "@label=x\\sKILL\\stester\\r\\nGLINE PING x");
	assert.ok(!/[\r\n]/.test(serialize("PRIVMSG #a\r\nKILL", ["#a", "hi\r\nQUIT"], { "bad key\r\n": "1" })));
});

test("guests get the fallback servers, and each server gets its own WEBIRC password", async () => {
	const { GuestSession } = await import("../server/guest.js");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-w-"));
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		defaultNetwork: { name: "X", host: "irc1.example", port: 6697, tls: true, servers: ["irc2.example"] },
		webirc: { "irc1.example": "one", "irc2.example": "two" },
	});
	const g = new GuestSession(server, { nick: "Kel", ip: "203.0.113.9", channels: ["#a"] });
	const net = g.networks.get("net");
	assert.deepEqual(net.config.servers.map((s) => s.host), ["irc2.example"]);
	g.lastIp = "203.0.113.9";
	const w = server.webircFor(net);
	assert.deepEqual(w.byHost, { "irc1.example": "one", "irc2.example": "two" });
	assert.equal(w.ip, "203.0.113.9");
	server.config.webirc = { "*": "all" };
	assert.deepEqual(server.webircFor(net).byHost, { "irc1.example": "all", "irc2.example": "all" });
	for (const n of g.networks.values()) n.disconnect?.();
});

test("a refused connection backs off (accounts) or stops (guests) instead of retrying in 2s", async () => {
	const { IrcConnection } = await import("../server/irc/connection.js");
	let conns = 0;
	const srv = net.createServer((s) => {
		conns++;
		s.once("data", () => s.end("ERROR :Closing Link: [gw.example.org] (CGI:IRC -- No access)\r\n"));
	});
	await new Promise((r) => srv.listen(0, "127.0.0.1", r));
	const port = srv.address().port;
	try {
		const ev = [];
		const a = new IrcConnection({ host: "127.0.0.1", port, tls: false, nick: "K", autoReconnect: true });
		a.on("reconnecting", (e) => ev.push(e));
		a.on("error", () => {});
		a.connect();
		await wait(600);
		assert.equal(ev.length, 1);
		assert.ok(ev[0].refused && ev[0].delay >= 50_000, JSON.stringify(ev[0]));
		a.quit();

		const fin = [];
		const g = new IrcConnection({ host: "127.0.0.1", port, tls: false, nick: "G", autoReconnect: true, stopOnRefusal: true });
		g.on("refused", (e) => fin.push(e));
		g.on("reconnecting", (e) => fin.push({ retry: e }));
		g.on("error", () => {});
		g.connect();
		await wait(600);
		assert.equal(fin.length, 1);
		assert.match(fin[0].reason, /No access/);
		assert.equal(conns, 2);
	} finally {
		srv.close();
	}
});

test("guest nickname suggestion: prefix plus random digits", async () => {
	const { makeGuestNick } = await import("../server/guest.js");
	const n = makeGuestNick("ExampleChat#####");
	assert.match(n, /^ExampleChat\d{5}$/);
	assert.match(makeGuestNick(), /^Guest\d{5}$/);
});

test("a guest's ident is their nickname", async () => {
	const { GuestSession } = await import("../server/guest.js");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-id-"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, defaultNetwork: { name: "X", host: "irc.example", port: 6697, tls: true } });
	for (const [nick, ident] of [["ExampleChat1658", "ExampleChat1658"], ["[Kel]|away", "Kelaway"], ["{|}", "guest"]]) {
		const g = new GuestSession(server, { nick, ip: "203.0.113.9" });
		assert.equal(g.networks.get("net").config.username, ident);
		for (const n of g.networks.values()) n.disconnect?.();
	}
});

test("quit and part messages come from the config; guests can't override them", async () => {
	const { GuestSession } = await import("../server/guest.js");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-q-"));
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		defaultNetwork: { name: "X", host: "irc.example", port: 6697, tls: true },
		quitMessage: "Bye from Example",
		partMessage: "Off out",
		guest: { quitMessage: "Web chat closed (Example)", partMessage: "Guest left" },
	});
	const g = new GuestSession(server, { nick: "G", ip: "203.0.113.9" });
	assert.equal(g.quitText(), "Web chat closed (Example)");
	assert.equal(g.partText("my own"), "Guest left");
	const u = Object.create(g);
	u.guest = false;
	u.settings = { quitMessage: "", partMessage: "" };
	assert.equal(u.quitText(), "Bye from Example");
	assert.equal(u.partText(), "Off out");
	u.settings = { quitMessage: "Lumen — a modern IRC client", partMessage: "Mine" }; // the default text before the rename
	assert.equal(u.quitText(), "Bye from Example", "the old built-in default counts as not set");
	assert.equal(u.partText(), "Mine");
	for (const n of g.networks.values()) n.disconnect?.();
});
