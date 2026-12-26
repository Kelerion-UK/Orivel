import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse, serialize, unescapeTag, escapeTag, makeCasefold } from "../server/irc/parser.js";
import { createMechanism, authenticateChunks, chooseMechanism } from "../server/irc/sasl.js";
import { splitText } from "../server/irc/connection.js";
import { Network, irccloudAvatar } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { MockIrcd } from "./mock-ircd.js";
import netmod from "node:net";

test("parses tags, prefix and trailing", () => {
	const m = parse("@time=2026-01-01T00:00:00.000Z;+draft/reply=abc;msgid=x\\sy :nick!user@host PRIVMSG #chan :hello world");
	assert.equal(m.command, "PRIVMSG");
	assert.deepEqual(m.params, ["#chan", "hello world"]);
	assert.equal(m.nick, "nick");
	assert.equal(m.user, "user");
	assert.equal(m.host, "host");
	assert.equal(m.tags["+draft/reply"], "abc");
	assert.equal(m.tags.msgid, "x y");
});

test("tag escaping round-trips", () => {
	const v = "a;b c\\d\r\ne";
	assert.equal(unescapeTag(escapeTag(v)), v);
	assert.equal(serialize("TAGMSG", ["#c"], { "+typing": "active" }), "@+typing=active TAGMSG #c");
	assert.equal(serialize("PRIVMSG", ["#c", ":)"]), "PRIVMSG #c ::)");
});

test("rfc1459 casemapping", () => {
	const f = makeCasefold("rfc1459");
	assert.equal(f("Nick[A]\\~"), "nick{a}|^");
});

test("SCRAM-SHA-256 matches RFC 7677 test vector", () => {
	const mech = createMechanism("SCRAM-SHA-256", "user", "pencil", "rOprNGfwEbeRWgbNEkqO");
	assert.equal(mech.step(""), "n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
	const serverFirst = "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096";
	const final = mech.step(Buffer.from(serverFirst).toString("base64"));
	assert.equal(final, "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=");
	assert.equal(mech.step(Buffer.from("v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=").toString("base64")), "");
});

test("SASL helpers", () => {
	assert.deepEqual(authenticateChunks(""), ["+"]);
	const big = "x".repeat(300); // 400 base64 chars exactly
	assert.deepEqual(authenticateChunks(big).slice(-1), ["+"]);
	assert.equal(chooseMechanism("AUTO", ["PLAIN", "SCRAM-SHA-256"], false), "SCRAM-SHA-256");
	assert.equal(chooseMechanism("AUTO", ["PLAIN", "EXTERNAL"], true), "EXTERNAL");
});

test("splitText respects byte limits and words", () => {
	const parts = splitText("héllo ".repeat(100).trim(), 50);
	assert.ok(parts.every((p) => Buffer.byteLength(p) <= 50));
	assert.equal(parts.join(" "), "héllo ".repeat(100).trim());
});

test("IRCCloud avatar mapping", () => {
	assert.equal(irccloudAvatar("uid12345"), "https://static.irccloud-cdn.com/avatar-redirect/12345");
	assert.equal(irccloudAvatar("~sid42"), "https://static.irccloud-cdn.com/avatar-redirect/42");
	assert.equal(irccloudAvatar("bob"), null);
});

function fakeSession(dir) {
	const events = [];
	const s = {
		username: "tester",
		store: new MessageStore(path.join(dir, "m.sqlite")),
		settings: { highlightWords: ["orivel"], autoAway: false },
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
	return s;
}

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test("end-to-end against mock IRCv3 server", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-"));
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const session = fakeSession(dir);
	const net = new Network(session, {
		host: "127.0.0.1",
		port,
		tls: false,
		nick: "me",
		sasl: { mechanism: "PLAIN", account: "me", password: "hunter2" },
		autojoin: ["#test"],
		metadata: { avatar: "https://example.com/me.png" },
	});
	net.connect();
	try {
		// before-connect metadata: SUB and SET are sent before CAP END
		const sub = await ircd.waitFor((m) => m.command === "METADATA" && m.params[1] === "SUB");
		assert.ok(sub.params.includes("avatar"));
		const set = await ircd.waitFor((m) => m.command === "METADATA" && m.params[1] === "SET");
		assert.deepEqual(set.params, ["*", "SET", "avatar", "https://example.com/me.png"]);
		const capEndIdx = () => ircd.received.findIndex((m) => m.command === "CAP" && m.params[0] === "END");
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		assert.ok(ircd.received.indexOf(set) < capEndIdx(), "metadata set before CAP END");
		// SASL happened
		assert.ok(ircd.received.some((m) => m.command === "AUTHENTICATE" && m.params[0] === "PLAIN"));
		await ircd.waitFor((m) => m.command === "JOIN" && m.params[0] === "#test");
		assert.ok(net.conn.has("draft/metadata-2"));
		assert.ok(net.conn.has("echo-message"));
		assert.equal(net.conn.account, "me");
		// STS ignored? (plaintext connection with no port= so nothing happens)

		const S = ":mock.server";
		ircd.send(`@time=2026-01-01T10:00:00.000Z :me!me@host JOIN #test me :Me`);
		ircd.send(`${S} 353 me = #test :@me!me@host +bob!uid12345@irccloud.com carol!carol@h`);
		ircd.send(`${S} 366 me #test :End of NAMES`);
		ircd.send(`:mock.server METADATA carol avatar * :https://img.example/carol.png`);
		ircd.send(`:mock.server METADATA #test avatar * :https://img.example/chan.png`);
		await tick();
		const buf = net.getBuffer("#test");
		assert.ok(buf.joined);
		assert.equal(buf.members.size, 3);
		assert.equal(buf.members.get("me"), "o");
		const members = net.membersView(buf);
		const bob = members.find((u) => u.nick === "bob");
		assert.equal(bob.avatar, "https://static.irccloud-cdn.com/avatar-redirect/12345");
		assert.equal(bob.avatarSource, "irccloud");
		const carol = members.find((u) => u.nick === "carol");
		assert.equal(carol.avatar, "https://img.example/carol.png");
		assert.equal(net.bufferView(buf).avatar, "https://img.example/chan.png");

		// Chathistory LATEST requested after NAMES
		await ircd.waitFor((m) => m.command === "CHATHISTORY" && m.params[0] === "LATEST" && m.params[1] === "#test");
		ircd.send(`@batch=h1 ${S} BATCH +h1 chathistory #test`.replace("@batch=h1 ", ""));
		ircd.send(`@batch=h1;msgid=old1;time=2026-01-01T09:00:00.000Z :carol!carol@h PRIVMSG #test :from history`);
		ircd.send(`@batch=h1;msgid=old2;time=2026-01-01T09:01:00.000Z :bob!uid12345@irccloud.com PRIVMSG #test :hey orivel fans`);
		ircd.send(`${S} BATCH -h1`);
		await tick();
		const hist = session.events.find((e) => e.t === "msgs" && e.history);
		assert.equal(hist.msgs.length, 2);
		assert.equal(hist.msgs[1].highlight, true, "custom highlight word");

		// Reply + reaction + typing + redaction
		ircd.send(`@msgid=m1;time=2026-01-01T10:01:00.000Z;+draft/reply=old1 :bob!uid12345@irccloud.com PRIVMSG #test :replying`);
		ircd.send(`@+typing=active :carol!carol@h TAGMSG #test`);
		ircd.send(`@+draft/react=👍;+draft/reply=m1 :carol!carol@h TAGMSG #test`);
		ircd.send(`@+draft/react=❤️;+reply=m1 :dave!dave@h TAGMSG #test`); // spec form: +reply only
		await tick();
		const replyMsg = session.store.get("tester", net.id, "m1").msg;
		assert.equal(replyMsg.replyTo, "old1");
		assert.deepEqual(replyMsg.reactions, { "👍": ["carol"], "❤️": ["dave"] });
		assert.ok(session.events.some((e) => e.t === "typing" && e.nick === "carol" && e.state === "active"));
		ircd.send(`:bob!uid12345@irccloud.com REDACT #test m1 :oops`);
		await tick();
		assert.ok(session.store.get("tester", net.id, "m1").msg.redacted);

		// Incoming multiline
		ircd.send(`@msgid=ml1 :carol!carol@h BATCH +ml draft/multiline #test`);
		ircd.send(`@batch=ml :carol!carol@h PRIVMSG #test :line one`);
		ircd.send(`@batch=ml :carol!carol@h PRIVMSG #test :line two`);
		ircd.send(`@batch=ml;draft/multiline-concat :carol!carol@h PRIVMSG #test : continued`);
		ircd.send(`:mock.server BATCH -ml`);
		await tick();
		assert.equal(session.store.get("tester", net.id, "ml1").msg.text, "line one\nline two continued");

		// Outgoing multiline + reply tag + label
		net.sendMessage(buf, "first\nsecond", { replyTo: "old2", tempId: "t1" });
		const batchStart = await ircd.waitFor((m) => m.command === "BATCH" && m.params[1] === "draft/multiline");
		assert.equal(batchStart.tags["+draft/reply"], "old2");
		assert.equal(batchStart.tags["+reply"], "old2", "the ratified name goes out too");
		assert.ok(batchStart.tags.label);
		// Outgoing reaction and typing
		net.sendReaction(buf, "old2", "🎉");
		const react = await ircd.waitFor((m) => m.command === "TAGMSG" && m.tags["+draft/react"]);
		assert.equal(react.tags["+draft/reply"], "old2");
		assert.equal(react.tags["+reply"], "old2", "the react draft says reactions MUST carry +reply");
		net.sendTyping(buf, "active");
		await ircd.waitFor((m) => m.command === "TAGMSG" && m.tags["+typing"] === "active");

		// Echo with label resolves tempId
		net.sendMessage(buf, "hello", { tempId: "t2" });
		const sent = await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[1] === "hello");
		ircd.send(`@label=${sent.tags.label};msgid=e1 :me!me@host PRIVMSG #test :hello`);
		await tick();
		const echoed = session.events.find((e) => e.t === "msg" && e.msg.id === "e1");
		assert.equal(echoed.msg.tempId, "t2");

		// Read marker
		ircd.send(`:mock.server MARKREAD #test timestamp=2026-01-01T10:01:00.000Z`);
		await tick();
		assert.equal(buf.lastRead, Date.parse("2026-01-01T10:01:00.000Z"));
		// MARKREAD carries a real message's time (read-marker spec), the newest one read, not the read time itself
		const readAt = Date.parse("2026-01-01T10:05:00.000Z");
		const newest = net.store.before(net.uid, net.id, buf.key, readAt + 1, 1)[0];
		assert.ok(newest?.time && newest.time <= readAt);
		net.setRead(buf, readAt);
		await ircd.waitFor((m) => m.command === "MARKREAD" && m.params[1] === "timestamp=" + new Date(newest.time).toISOString());

		// Channel rename
		ircd.send(`:mock.server RENAME #test #renamed :moving`);
		await tick();
		assert.ok(net.getBuffer("#renamed"));
		assert.ok(!net.getBuffer("#test"));
		assert.equal(session.store.get("tester", net.id, "m1").buf, "#renamed");

		// Own metadata confirmation
		ircd.send(`:mock.server 761 me * display-name * :Me Myself`);
		await tick();
		assert.equal(net.config.metadata["display-name"], "Me Myself");

		// Search via FTS
		const results = (await session.store.search("tester", { query: "histor" }));
		assert.equal(results.length, 1);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("tlsServername: connect to one address, verify the certificate as another name (primary server only)", async () => {
	const tls = (await import("node:tls")).default;
	const { IrcConnection } = await import("../server/irc/connection.js");
	const seen = [];
	const real = tls.connect;
	tls.connect = (opts) => {
		seen.push(opts.servername);
		const s = new netmod.Socket();
		queueMicrotask(() => s.destroy());
		return s;
	};
	try {
		const c = new IrcConnection({ host: "198.51.100.20", port: 6697, tls: true, tlsServername: "irc.example.net", servers: [{ host: "irc2.example.net", port: 6697, tls: true }], nick: "me", autoReconnect: false });
		c.on("error", () => {});
		c.connect();
		assert.equal(seen[0], "irc.example.net", "the primary address is verified as the given name");
		const plain = new IrcConnection({ host: "irc.example.net", port: 6697, tls: true, nick: "me", autoReconnect: false });
		plain.on("error", () => {});
		plain.connect();
		assert.equal(seen[1], "irc.example.net", "without it, the host itself");
		const ip = new IrcConnection({ host: "192.0.2.1", port: 6697, tls: true, nick: "me", autoReconnect: false });
		ip.on("error", () => {});
		ip.connect();
		assert.equal(seen[2], undefined, "an IP without tlsServername sends no name");
	} finally {
		tls.connect = real;
	}
});

test("reply tags: both names unless the server's CLIENTTAGDENY blocks one", async () => {
	const { Network } = await import("../server/network.js");
	const mk = (deny) => Object.assign(Object.create(Network.prototype), { conn: { isupport: new Map(deny ? [["CLIENTTAGDENY", deny]] : []) } });
	assert.deepEqual(mk(null).replyTags("a1"), { "+reply": "a1", "+draft/reply": "a1" });
	assert.deepEqual(mk("*,-draft/react,-draft/typing,-typing,-draft/channel-context,-draft/reply,-reply").replyTags("a1"), { "+reply": "a1", "+draft/reply": "a1" }, "UnrealIRCd 6.2.8 as seen on a live network");
	assert.deepEqual(mk("*,-draft/reply").replyTags("a1"), { "+draft/reply": "a1" });
	assert.deepEqual(mk("reply").replyTags("a1"), { "+draft/reply": "a1" });
	assert.deepEqual(mk("*").replyTags("a1"), {});
});
