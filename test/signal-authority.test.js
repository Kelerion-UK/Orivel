import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { sameNetworkHost } from "../server/util.js";
import { peerEdit } from "../server/index.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const fold = (n) => String(n).toLowerCase();

test("who counts as the author of a message", () => {
	const { mk } = net();
	const n = new Network(mk("a"), { name: "N", host: "irc.example.net", port: 6697, nick: "a" });
	const m = (o) => ({ nick: "eve", ...o });
	const who = (o) => ({ nick: "eve", ...o });
	// Both logged in: the account decides, not the nick
	assert.equal(n.sameAuthor(m({ account: "eve" }), who({ nick: "other", account: "EVE" })), true);
	assert.equal(n.sameAuthor(m({ account: "eve" }), who({ account: "mallory" })), false, "same nick, different account");
	assert.equal(n.sameAuthor(m({ account: "eve" }), who({})), false, "sender not logged in");
	// No account on the message: nick, user and host must all match
	assert.equal(n.sameAuthor(m({ user: "e", host: "c1" }), who({ nick: "EVE", user: "e", host: "c1" })), true);
	assert.equal(n.sameAuthor(m({ user: "e", host: "c1" }), who({ user: "e", host: "c2" })), false, "someone else who took the nick");
	assert.equal(n.sameAuthor(m({}), who({ user: "e", host: "c1" })), false, "no host recorded");
});

test("same network means the same host name, never what a server calls itself", () => {
	assert.equal(sameNetworkHost("irc.example.net", "IRC.example.net"), true);
	assert.equal(sameNetworkHost("irc.example.net", "irc.evil.example"), false);
	assert.equal(sameNetworkHost("irc.example.net", "irc.example.net.evil.example"), false);
	assert.equal(sameNetworkHost("a.example", "b.example", [["a.example", "b.example"]]), true, "administrator's sameNetwork group");
	assert.equal(sameNetworkHost("a.example", "c.example", [["a.example", "b.example"]]), false);
	assert.equal(sameNetworkHost("", ""), false);
});

function net(extra = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sig-"));
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	const server = { sessions: new Map(), avatarUrl: (u) => u, webircFor: () => null };
	const mk = (username) => {
		const s = { username, store, settings: {}, server, networks: new Map(), events: [], broadcast() {}, save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {} };
		server.sessions.set(username, s);
		return s;
	};
	return { mk, server, store, extra };
}

test("another network that claims the same name is not the same network", () => {
	const { mk } = net();
	const a = new Network(mk("a"), { name: "N", host: "irc.libera.example", port: 6697, nick: "a", ircNetwork: "Libera.Chat" });
	const b = new Network(mk("b"), { name: "N", host: "irc.attacker.example", port: 6697, nick: "b", ircNetwork: "Libera.Chat" });
	assert.equal(a.sameIrcNetwork(b), false);
	assert.equal(a.sameIrcNetwork(b, "a-very-long-looking-message-id"), false, "a message ID proves nothing either");
	const c = new Network(mk("c"), { name: "N", host: "irc.libera.example", port: 6667, nick: "c", ircNetwork: "Libera.Chat" });
	assert.equal(a.sameIrcNetwork(c), true, "same host, another port");
});

test("delete signals from IRC: off by default, and only from the author", async () => {
	const { mk, store } = net();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const s = mk("kel");
	const kel = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	s.networks.set(kel.id, kel);
	kel.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(400);
		ircd.send(":Kestrel!k@h JOIN #chan");
		ircd.send(":eve!e@evehost JOIN #chan");
		await wait();
		const send = (id, text) => ircd.send(`@msgid=${id} :eve!e@evehost PRIVMSG #chan :${text}`);
		const get = (id) => store.get(kel.uid, kel.id, id)?.msg;
		const del = (from, id) => ircd.send(`:${from} PRIVMSG #chan :\x01ORIVEL DELETE ${id}\x01`);
		const tagdel = (from, id) => ircd.send(`@+orivel/delete=${id} :${from} TAGMSG #chan`);
		for (const id of ["m1", "m2", "m3", "m4", "m5", "m6"]) send(id, "hello " + id);
		await wait();

		// 1. Signals are off: even the real author's signal is ignored
		del("eve!e@evehost", "m1");
		tagdel("eve!e@evehost", "m1");
		await wait();
		assert.equal(get("m1").redacted, undefined, "orivelSignals is off: received signals are ignored");

		kel.config.orivelSignals = true;
		// 2. Someone who took eve's nick (different host) is refused, over both CTCP and tag
		del("eve!x@attackerhost", "m2");
		tagdel("eve!x@attackerhost", "m2");
		await wait();
		assert.equal(get("m2").redacted, undefined, "nick takeover cannot delete");
		// 3. Another nick entirely is refused
		del("mallory!m@evehost", "m3");
		await wait();
		assert.equal(get("m3").redacted, undefined);
		// 4. The real author works
		del("eve!e@evehost", "m4");
		await wait();
		assert.ok(get("m4").redacted, "the author can delete");
		// The same checks over the tag (TAGMSG) route: the author works, so the refusals above mean something
		tagdel("eve!e@evehost", "m6");
		await wait();
		assert.ok(get("m6").redacted, "the author can delete over a tag too");
		// 5. Logged-in accounts: same nick but a different account is refused
		store.mutate(kel.uid, kel.id, "m5", (x) => { x.account = "eve"; });
		ircd.send("@account=mallory;+orivel/delete=m5 :eve!e@evehost TAGMSG #chan");
		await wait();
		assert.equal(get("m5").redacted, undefined, "different account, same nick");
		ircd.send("@account=eve;+orivel/delete=m5 :evenew!e@elsewhere TAGMSG #chan");
		await wait();
		assert.ok(get("m5").redacted, "same account, any nick");
	} finally {
		kel.disconnect();
		await ircd.close();
	}
});

test("a REDACT only reaches messages in the window it names", async () => {
	const { mk, store } = net();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const s = mk("kel");
	const kel = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	s.networks.set(kel.id, kel);
	kel.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(400);
		for (const c of ["#a", "#b"]) ircd.send(`:Kestrel!k@h JOIN ${c}`);
		ircd.send("@msgid=r1 :eve!e@h PRIVMSG #a :in a");
		await wait();
		kel.applyRedact("r1", "eve", null, kel.getBuffer("#b").key);
		assert.equal(store.get(kel.uid, kel.id, "r1").msg.redacted, undefined, "named another channel");
		kel.applyRedact("r1", "eve", null, kel.getBuffer("#a").key);
		assert.ok(store.get(kel.uid, kel.id, "r1").msg.redacted);
	} finally {
		kel.disconnect();
		await ircd.close();
	}
});

test("edits from another Orivel user need the same host and the same account", () => {
	const { mk, store } = net();
	const victim = new Network(mk("victim"), { name: "N", host: "irc.libera.example", port: 6697, nick: "v", ircNetwork: "Libera.Chat" });
	const attacker = new Network(mk("attacker"), { name: "N", host: "irc.attacker.example", port: 6697, nick: "eve", ircNetwork: "Libera.Chat" });
	victim.session.server.sessions.get("victim").networks.set(victim.id, victim);
	attacker.session.server.sessions.get("attacker").networks.set(attacker.id, attacker);
	const copy = victim.ensureBuffer("#chan", "channel");
	victim.addMessage(copy, { id: "LONGLONGLONGLONG1", type: "message", nick: "eve", user: "e", host: "h", account: "eve", text: "original" });
	attacker.conn = { account: "eve", registered: true, isupport: new Map(), isChannel: () => true };
	attacker.getUser("eve", true).account = "eve";
	const server = { sessions: victim.session.server.sessions };
	const r = peerEdit.call(server, attacker, "LONGLONGLONGLONG1", "forged");
	assert.equal(r.applied, 0, "a server that only claims the same network name");
	assert.equal(store.get(victim.uid, victim.id, "LONGLONGLONGLONG1").msg.text, "original");
});
