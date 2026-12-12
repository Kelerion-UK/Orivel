// Edits and deletes reach other users' stored history, so authorship is account, or nick plus user@host: never a bare nick.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { peerDelete, peerEdit } from "../server/index.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const CTCP_DEL = (id) => `\x01ORIVEL DELETE ${id}\x01`;

function installation() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-spoof-"));
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	const server = { sessions: new Map(), avatarUrl: (u) => u, webircFor: () => null, peerDelete, peerEdit };
	const session = (username) => {
		const s = { username, store, settings: {}, server, networks: new Map(), broadcast() {}, save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {} };
		server.sessions.set(username, s);
		return s;
	};
	return { server, session };
}

async function connect(session, ircd, nick, extra = {}) {
	const port = await ircd.listen();
	const net = new Network(session, { name: "Net", host: "127.0.0.1", port, tls: false, nick, ...extra });
	session.networks.set(net.id, net);
	net.connect();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
	await wait(300);
	net.conn.caps.enabled.delete("draft/message-redaction");
	return net;
}
const get = (net, id) => net.store.get(net.uid, net.id, id)?.msg;

test("remote delete signal: a nick alone is not the author; account or nick+user@host is", async () => {
	const { session } = installation();
	const ircd = new MockIrcd();
	const net = await connect(session("v"), ircd, "bob", { orivelSignals: true });
	try {
		ircd.send(":bob!b@h JOIN #chan");
		ircd.send("@msgid=a1;account=alice :alice!a@home PRIVMSG #chan :registered");
		ircd.send("@msgid=a2;account=alice :alice!a@home PRIVMSG #chan :registered too");
		ircd.send("@msgid=c1 :carol!c@carol.host PRIVMSG #chan :unregistered");
		ircd.send("@msgid=c2 :carol!c@carol.host PRIVMSG #chan :unregistered too");
		ircd.send("@msgid=c3 :carol!c@carol.host PRIVMSG #chan :unregistered three");
		await wait();
		const del = (tags, prefix, id) => ircd.send(`${tags ? "@" + tags + " " : ""}:${prefix} PRIVMSG #chan :${CTCP_DEL(id)}`);

		del("", "alice!x@evil", "a1"); // nick only, no account
		del("account=mallory", "alice!a@home", "a1"); // same nick and user@host, other account
		del("", "carol!x@evil", "c1"); // nick only, other user@host
		del("", "carol!c@other.host", "c1");
		await wait();
		for (const id of ["a1", "c1"]) assert.equal(get(net, id).redacted, undefined, `${id} survives a spoofed nick`);

		del("account=alice", "alice2!z@elsewhere", "a1"); // same account, other nick/host: still alice
		del("", "carol!c@CAROL.host", "c1");
		await wait();
		assert.ok(get(net, "a1").redacted, "same account");
		assert.ok(get(net, "c1").redacted, "same nick, user and host");

		// the +orivel/delete tag takes the same path
		ircd.send("@+orivel/delete=a2 :alice!x@evil TAGMSG #chan");
		ircd.send("@+orivel/delete=c2 :carol!x@evil TAGMSG #chan");
		await wait();
		assert.equal(get(net, "a2").redacted, undefined);
		assert.equal(get(net, "c2").redacted, undefined);
		ircd.send("@+orivel/delete=c2 :carol!c@carol.host TAGMSG #chan");
		await wait();
		assert.ok(get(net, "c2").redacted);

		// a stored message with no user@host can't be claimed on its nick
		net.addMessage(net.getBuffer("#chan"), { id: "n1", type: "message", nick: "dave", text: "old" });
		del("", "dave!d@h", "n1");
		await wait();
		assert.equal(get(net, "n1").redacted, undefined);
		// operators can still delete
		ircd.send(":ChanServ!s@services MODE #chan +o bob");
		ircd.send(":bob!b@h JOIN #chan");
		await wait();
		ircd.send(":carol!c@carol.host JOIN #chan");
		ircd.send(":op!o@h JOIN #chan");
		ircd.send(":ChanServ!s@services MODE #chan +o op");
		await wait();
		del("", "op!o@h", "c3");
		await wait();
		assert.ok(get(net, "c3").redacted, "channel operator path unchanged");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("sameAuthor: account beats nick, and missing user or host is refused", () => {
	const net = new Network({ username: "u", store: null, settings: {}, server: {}, networks: new Map(), broadcast() {}, save() {} }, { name: "n", host: "h", port: 1, nick: "me" });
	assert.equal(net.sameAuthor({ nick: "a", account: "Al" }, { nick: "zzz", account: "al" }), true);
	assert.equal(net.sameAuthor({ nick: "a", account: "al" }, { nick: "a", account: null, user: "u", host: "h" }), false);
	assert.equal(net.sameAuthor({ nick: "a", user: "u", host: "H" }, { nick: "A", user: "u", host: "h" }), true);
	assert.equal(net.sameAuthor({ nick: "a", user: "u", host: "h" }, { nick: "a" }), false);
	assert.equal(net.sameAuthor({ nick: "a" }, { nick: "a", user: "u", host: "h" }), false);
});

test("peer edit and delete: same author syncs; a fake server claiming the same network name does not", async () => {
	const { session, server } = installation();
	const real = new MockIrcd();
	const fake = new MockIrcd();
	const sk = session("kel");
	const si = session("ivan");
	const sx = session("mallory");
	const kel = await connect(sk, real, "Kestrel");
	const eye = new Network(si, { name: "Net", host: "127.0.0.1", port: real.server.address().port, tls: false, nick: "i" });
	si.networks.set(eye.id, eye);
	eye.connect();
	const evil = await connect(sx, fake, "Kestrel"); // a fake IRCd that hands out the victim's nick
	try {
		await wait(300);
		for (const n of [kel, eye, evil]) n.conn.caps.enabled.delete("draft/message-redaction");
		real.send(":Kestrel!k@h JOIN #chan");
		real.send(":i!i@h JOIN #chan");
		fake.send(":Kestrel!k@h JOIN #chan");
		fake.send(":mock.server 005 Kestrel NETWORK=Net :are supported");
		real.send(":mock.server 005 Kestrel NETWORK=Net :are supported");
		await wait();
		const post = (id, text) => {
			real.send(`@msgid=${id} :Kestrel!k@h PRIVMSG #chan :${text}`);
			fake.send(`@msgid=${id} :Kestrel!k@h PRIVMSG #chan :${text}`);
		};
		post("LONGMSGID0123456789a", "one");
		post("LONGMSGID0123456789b", "two");
		await wait();
		// legitimate: Kestrel edits and deletes on the real server, ivan's copy follows
		assert.equal(kel.editOwn("LONGMSGID0123456789a", "one (edited)").applied, 1);
		assert.equal(get(eye, "LONGMSGID0123456789a").text, "one (edited)");
		assert.equal(get(eye, "LONGMSGID0123456789a").edits.length, 1);
		assert.equal(kel.redact(kel.getBuffer("#chan"), "LONGMSGID0123456789b").applied, 1);
		assert.ok(get(eye, "LONGMSGID0123456789b").redacted);

		// the attacker, on the fake server with the victim's nick, edits and deletes the same ID
		const attacker = peerEdit.call(server, evil, "LONGMSGID0123456789a", "pwned");
		assert.equal(attacker.candidates, 0, "a different configured server is never a candidate");
		assert.equal(evil.sameIrcNetwork(eye), true, "the claimed network names do match");
		assert.equal(evil.sameServer(eye), false);
		const d = peerDelete.call(server, evil, evil.getBuffer("#chan"), "LONGMSGID0123456789a");
		assert.equal(d.candidates, 0);
		assert.equal(get(eye, "LONGMSGID0123456789a").redacted, undefined);
		assert.equal(get(eye, "LONGMSGID0123456789a").text, "one (edited)");
	} finally {
		kel.disconnect();
		eye.disconnect();
		evil.disconnect();
		await real.close();
		await fake.close();
	}
});

test("a guest who takes a registered-looking nick can't rewrite that person's messages for others", async () => {
	const { session } = installation();
	const ircd = new MockIrcd();
	const sv = session("victim");
	const sg = session("guest");
	const port = await ircd.listen();
	const mk = (s, nick) => {
		const n = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick });
		s.networks.set(n.id, n);
		n.connect();
		return n;
	};
	const watcher = mk(sv, "watcher");
	const guest = mk(sg, "alice");
	try {
		await wait(500);
		for (const n of [watcher, guest]) n.conn.caps.enabled.delete("draft/message-redaction");
		ircd.send(":watcher!w@h JOIN #chan");
		ircd.send(":alice!guest@guest.host JOIN #chan");
		await wait();
		// the real alice's old message, as the guest's history fetch brings it in (marked self because the nick matches)
		const old = { id: "al1", type: "message", nick: "alice", user: "alice", host: "real.host", text: "original", self: true };
		guest.addMessage(guest.ensureBuffer("#chan", "channel"), old, { history: true });
		watcher.addMessage(watcher.ensureBuffer("#chan", "channel"), { ...old, self: false });
		assert.equal(get(guest, "al1").self, true);
		const r = guest.editOwn("al1", "tampered");
		assert.equal(r.ok, true, "the guest's own copy still changes");
		assert.equal(r.applied, 0);
		assert.equal(get(watcher, "al1").text, "original");
		guest.redact(guest.getBuffer("#chan"), "al1");
		assert.equal(get(watcher, "al1").redacted, undefined);

		// no live line from ourselves yet: identity unknown, still refused
		const blind = mk(session("blind"), "alice");
		await wait(400);
		blind.addMessage(blind.ensureBuffer("#chan", "channel"), old, { history: true });
		assert.equal(blind.editOwn("al1", "tampered").applied, 0);
		assert.equal(get(watcher, "al1").text, "original");
		blind.disconnect();
	} finally {
		watcher.disconnect();
		guest.disconnect();
		await ircd.close();
	}
});

test("a guest never edits or deletes other users' copies, even with an identical nick and user@host", async () => {
	const { session } = installation();
	const ircd = new MockIrcd();
	const sv = session("victim");
	const sg = session("guest2");
	sg.guest = true;
	const port = await ircd.listen();
	const mk = (s, nick) => {
		const n = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick });
		s.networks.set(n.id, n);
		n.connect();
		return n;
	};
	const watcher = mk(sv, "watcher");
	const guest = mk(sg, "alice");
	try {
		await wait(500);
		for (const n of [watcher, guest]) n.conn.caps.enabled.delete("draft/message-redaction");
		// without WEBIRC every guest shares the server's host and uses its nick as ident: the earlier guest "alice"
		// and this one are indistinguishable
		ircd.send(":alice!alice@server.ip JOIN #chan");
		await wait();
		const old = { id: "g1", type: "message", nick: "alice", user: "alice", host: "server.ip", text: "original", self: true };
		guest.addMessage(guest.ensureBuffer("#chan", "channel"), old, { history: true });
		watcher.addMessage(watcher.ensureBuffer("#chan", "channel"), { ...old, self: false });
		assert.equal(guest.selfIdentity().host, "server.ip", "identity matches the old author exactly");
		assert.equal(guest.editOwn("g1", "tampered").applied, 0);
		assert.equal(get(watcher, "g1").text, "original");
		guest.redact(guest.getBuffer("#chan"), "g1");
		assert.equal(get(watcher, "g1").redacted, undefined);
	} finally {
		watcher.disconnect();
		guest.disconnect();
		await ircd.close();
	}
});

test("sameServer: on the same host the port decides, with or without sameNetwork", () => {
	const net = (host, port, sameNetwork) => ({ config: { host, port }, session: { server: { config: { sameNetwork } } } });
	const same = (a, b) => Network.prototype.sameServer.call(a, b);
	for (const groups of [undefined, [], [["irc.example.net", "irc.example.org"]]]) {
		assert.equal(same(net("irc.example.net", 6697, groups), net("IRC.example.net", 6697)), true);
		assert.equal(same(net("irc.example.net", 6697, groups), net("irc.example.net", 7000)), false, `different port, sameNetwork ${JSON.stringify(groups)}`);
	}
	assert.equal(same(net("irc.example.net", 6697, [["irc.example.net", "irc.example.org"]]), net("irc.example.org", 6697)), true, "grouped hosts");
	assert.equal(same(net("irc.example.net", 6697), net("irc.example.org", 6697)), false, "different hosts, no groups");
});
