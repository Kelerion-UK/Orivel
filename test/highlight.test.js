import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { compileHighlighter, ruleRegex, normalizeRules } from "../server/highlight.js";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("highlight rules: whole word, anywhere, wildcards, case, channels, exceptions, regex safety", () => {
	const m = compileHighlighter({
		rules: [
			{ pattern: "deploy", match: "anywhere" },
			{ pattern: "kel*" },
			{ pattern: "Orivel", caseSensitive: true },
			{ pattern: "outage|down", match: "regex", channels: "#ops, #help-*" },
			{ pattern: "off", enabled: false },
			{ pattern: "ops-only", network: "n2" },
		],
		exceptions: ["*Serv", "*bot"],
	});
	const hit = (text, ctx = {}) => m(text, { myNick: "Alice", fromNick: "bob", networkId: "n1", ...ctx }).map((h) => text.substr(h.index, h.length));
	assert.deepEqual(hit("hey alice!"), ["alice"]);
	assert.deepEqual(hit("aliceslist"), []);
	assert.deepEqual(hit("[Alice] there"), ["Alice"]);
	assert.deepEqual(hit("we redeployed it"), ["deploy"]);
	assert.deepEqual(hit("kelvin here"), ["kelvin"]);
	assert.deepEqual(hit("skelly"), []);
	assert.deepEqual(hit("orivel"), []);
	assert.deepEqual(hit("Orivel"), ["Orivel"]);
	assert.deepEqual(hit("it's down", { channel: "#ops" }), ["down"]);
	assert.deepEqual(hit("it's down", { channel: "#general" }), []);
	assert.deepEqual(hit("it's down", { channel: "#help-desk" }), ["down"]);
	assert.deepEqual(hit("switch it off"), []);
	assert.deepEqual(hit("ops-only"), [], "rule for another network");
	assert.deepEqual(hit("ops-only", { networkId: "n2" }), ["ops-only"]);
	assert.deepEqual(hit("alice", { fromNick: "NickServ" }), [], "exceptions");
	assert.deepEqual(hit("alice", { fromNick: "LogBot" }), []);
	assert.deepEqual(compileHighlighter({ highlightNick: false })("hey alice", { myNick: "alice" }), [], "nick highlight can be turned off");
	assert.match(ruleRegex({ pattern: "(a+)+$", match: "regex" }).error, /slow/);
	assert.match(ruleRegex({ pattern: "a*", match: "regex" }).error, /every message/);
	assert.match(ruleRegex({ pattern: "[x", match: "regex" }).error, /valid/);
	assert.equal(normalizeRules([{ pattern: "  " }, "plain", { pattern: "x", match: "bogus" }]).map((r) => `${r.pattern}:${r.match}`).join(" "), "plain:word x:word");
});

test("messages from IRC are marked using the rules", async () => {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hl-")), "m.sqlite")),
		settings: { highlightRules: [{ pattern: "deploy", match: "anywhere" }, { pattern: "down", channels: "#ops" }], highlightExceptions: ["ChanServ"] },
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(300);
		ircd.send(":Kestrel!k@h JOIN #ops");
		ircd.send(":Kestrel!k@h JOIN #general");
		for (const [chan, from, text] of [
			["#ops", "bob", "redeploying now"],
			["#ops", "bob", "server is down"],
			["#general", "bob", "server is down"],
			["#general", "bob", "hi Kestrel"],
			["#general", "ChanServ", "Kestrel has been opped"],
			["#general", "bob", "nothing to see"],
		])
			ircd.send(`:${from}!u@h PRIVMSG ${chan} :${text}`);
		await wait(300);
		const marked = events.filter((e) => e.t === "msg" && e.msg.type === "message").map((e) => `${e.msg.highlight ? "★" : "·"} ${e.msg.text}`);
		assert.deepEqual(marked, ["★ redeploying now", "★ server is down", "· server is down", "★ hi Kestrel", "· Kestrel has been opped", "· nothing to see"]);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("old comma-separated highlight words carry over as rules, and saving cleans input", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hlmig-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("s3cret!"));
	const u = JSON.parse(fs.readFileSync(file, "utf8"));
	u.settings = { ...(u.settings || {}), highlightWords: ["orivel", "deploy"] };
	fs.writeFileSync(file, JSON.stringify(u));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	try {
		const cookie = (await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "s3cret!" }) })).headers.get("set-cookie").split(";")[0];
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
		const inbox = [];
		ws.on("message", (d) => inbox.push(JSON.parse(d)));
		await new Promise((r) => ws.on("open", r));
		await wait(300);
		const init = inbox.find((m) => m.t === "init");
		assert.deepEqual(init.settings.highlightRules.map((r) => `${r.pattern}:${r.match}`), ["orivel:word", "deploy:word"]);
		assert.equal(init.settings.highlightWords, undefined);
		ws.send(JSON.stringify({ t: "settings", settings: { highlightNick: false, highlightRules: [{ pattern: "x".repeat(500), match: "nonsense" }, { pattern: "" }], highlightExceptions: ["*bot", "*bot", ""] } }));
		await wait(200);
		const saved = JSON.parse(fs.readFileSync(file, "utf8")).settings;
		assert.equal(saved.highlightNick, false);
		assert.equal(saved.highlightRules.length, 1);
		assert.equal(saved.highlightRules[0].pattern.length, 200);
		assert.equal(saved.highlightRules[0].match, "word");
		assert.deepEqual(saved.highlightExceptions, ["*bot"]);
		ws.close();
	} finally {
		await server.close();
	}
});
