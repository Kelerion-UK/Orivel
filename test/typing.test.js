// Typing indicators between two Orivel users on the same IRC network, end to end:
// browser A → Orivel → IRC (TAGMSG +typing) → Orivel → browser B.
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

async function browser(port, user) {
	const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: user, password: "pw" }) });
	const cookie = r.headers.get("set-cookie").split(";")[0];
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
	const inbox = [];
	ws.on("message", (d) => inbox.push(JSON.parse(d)));
	await new Promise((res) => ws.on("open", res));
	await wait(300);
	return { ws, inbox, send: (o) => ws.send(JSON.stringify(o)), init: () => inbox.find((m) => m.t === "init") };
}

test("typing shows up for the other Orivel user (DM and channel); settings stay per user", async () => {
	const ircd = new MockIrcd();
	ircd.relay = true;
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-typing-"));
	loadConfig(home);
	for (const [u, nick, other] of [["alice", "Kestrel", "i"], ["sarah", "i", "Kestrel"]]) {
		const f = UserSession.create(path.join(home, "users"), u, hashPassword("pw"));
		const d = JSON.parse(fs.readFileSync(f, "utf8"));
		d.networks = [{ id: "n1", name: "Example", host: "127.0.0.1", port: ircPort, tls: false, nick, queries: [other] }];
		fs.writeFileSync(f, JSON.stringify(d));
	}
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	try {
		await wait(800);
		for (const s of server.sessions.values()) for (const n of s.networks.values()) n.ensureBuffer("#chat", "channel");
		const a = await browser(port, "alice");
		const b = await browser(port, "sarah");
		const netA = a.init().networks.find((n) => n.id === "n1");
		assert.equal(netA.features.typing, true, "server allows +typing (features.typing)");

		a.send({ t: "typing", netId: "n1", bufId: "n1/i", state: "active" });
		await ircd.waitFor((m) => m.command === "TAGMSG" && m.tags["+typing"] === "active");
		await wait(300);
		const ev = b.inbox.find((m) => m.t === "typing");
		assert.ok(ev, "the other user's browser got a typing event");
		assert.deepEqual([ev.bufId, ev.nick, ev.state], ["n1/kestrel", "Kestrel", "active"]);

		a.send({ t: "typing", netId: "n1", bufId: "n1/#chat", state: "active" });
		await wait(400);
		assert.ok(b.inbox.some((m) => m.t === "typing" && m.bufId === "n1/#chat" && m.nick === "Kestrel"), "channel typing too");
		// Settings are per user: alice switching auto-away on/off doesn't touch sarah's.
		const alice = server.sessions.get("alice");
		const sarah = server.sessions.get("sarah");
		assert.equal(alice.settings.autoAway, false, "auto-away is off by default");
		assert.equal(alice.settings.awayMessage, "");
		a.send({ t: "settings", settings: { autoAway: true, awayMessage: "brb" } });
		await wait(200);
		assert.equal(alice.settings.autoAway, true);
		assert.equal(sarah.settings.autoAway, false, "sarah unaffected");
		assert.equal(sarah.settings.awayMessage, "");
		assert.ok(!b.inbox.some((m) => m.t === "settings"), "sarah's browser isn't sent alice's settings");
		a.send({ t: "settings", settings: { autoAway: false } });
		await ircd.waitFor((m) => m.command === "AWAY" && m.params.length === 0);
		a.ws.close();
		b.ws.close();
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("edit for Orivel users: the author's edit reaches the other Orivel user's copy; nobody else can edit it", async () => {
	const ircd = new MockIrcd();
	ircd.relay = true;
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-edit-"));
	loadConfig(home);
	for (const [u, nick] of [["alice", "Kestrel"], ["sarah", "i"]]) {
		const f = UserSession.create(path.join(home, "users"), u, hashPassword("pw"));
		const d = JSON.parse(fs.readFileSync(f, "utf8"));
		d.networks = [{ id: "n1", name: "Example", host: "127.0.0.1", port: ircPort, tls: false, nick, autojoin: ["#chat"] }];
		fs.writeFileSync(f, JSON.stringify(d));
	}
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	try {
		await wait(800);
		for (const s of server.sessions.values()) for (const n of s.networks.values()) n.ensureBuffer("#chat", "channel");
		const a = await browser(port, "alice");
		const b = await browser(port, "sarah");
		a.send({ t: "send", netId: "n1", bufId: "n1/#chat", text: "helo everyone" });
		await wait(500);
		const mine = server.store.before("alice", "n1", "#chat", Date.now() + 1000, 5).find((m) => m.text === "helo everyone");
		const theirs = server.store.before("sarah", "n1", "#chat", Date.now() + 1000, 5).find((m) => m.text === "helo everyone");
		assert.ok(mine?.self && theirs, "both have the message");
		assert.equal(mine.id, theirs.id, "same msgid");

		// sarah can't edit alice's message
		b.send({ t: "edit", reqId: 7, netId: "n1", msgid: theirs.id, text: "hacked" });
		await wait(200);
		assert.equal(b.inbox.find((m) => m.reqId === 7).ok, false);

		a.send({ t: "edit", reqId: 8, netId: "n1", msgid: mine.id, text: "hello everyone" });
		await wait(300);
		const r = a.inbox.find((m) => m.reqId === 8);
		assert.deepEqual([r.ok, r.applied], [true, 1]);
		const after = server.store.get("sarah", "n1", mine.id).msg;
		assert.equal(after.text, "hello everyone");
		assert.ok(after.editedAt);
		assert.equal(after.edits[0].text, "helo everyone", "the original is kept");
		assert.ok(b.inbox.some((m) => m.t === "msg-update" && m.msg.text === "hello everyone"), "sarah's browser updated live");
		assert.ok(!ircd.received.some((m) => m.command === "PRIVMSG" && /hello everyone/.test(m.params[1] || "")), "nothing extra sent to IRC");
		// A multi-line edit keeps its line breaks (CRLF from the browser becomes "\n")
		a.send({ t: "edit", reqId: 9, netId: "n1", msgid: mine.id, text: "line one\r\nline two\n" });
		await wait(300);
		assert.equal(a.inbox.find((m) => m.reqId === 9).ok, true);
		assert.equal(server.store.get("sarah", "n1", mine.id).msg.text, "line one\nline two");
		a.ws.close();
		b.ws.close();
	} finally {
		await server.close();
		await ircd.close();
	}
});
