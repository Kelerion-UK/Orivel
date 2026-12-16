import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { MockIrcd } from "./mock-ircd.js";

const NICK = "{bright`star}TK";
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function setup() {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-q-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		focus: (b) => events.push({ t: "focus", bufId: b.id }),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	net.connect();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
	await wait(300);
	// History imported from The Lounge for that nick
	s.store.insert("alice", net.id, net.fold(NICK), { id: "tl-old", time: Date.now() - 86_400_000, type: "message", nick: NICK, text: "chat from The Lounge days" });
	return { s, ircd, net, events };
}

test("/query with a nick full of {}` opens it, says online/offline, and has its history", async () => {
	const { s, ircd, net, events } = await setup();
	try {
		events.length = 0;
		handleCommand(net, net.buffers.get("*server*"), "/query " + NICK, {});
		const b = net.getBuffer(NICK);
		assert.ok(b, "window exists");
		assert.equal(b.name, NICK);
		const order = events.filter((e) => (e.t === "buffer" && e.buffer.id === b.id) || e.t === "focus").map((e) => e.t);
		assert.deepEqual(order.slice(-2), ["buffer", "focus"], "the browser gets the window, then is told to switch to it");
		const ison = await ircd.waitFor((m) => m.command === "ISON");
		assert.deepEqual(ison.params, [NICK]);
		ircd.send(":mock.server 303 Kestrel :"); // nobody online
		await wait();
		assert.ok(events.some((e) => e.t === "msg" && e.bufId === b.id && e.msg.text === `${NICK} is offline`));
		// History is there for the window to load
		assert.equal(s.store.before("alice", net.id, b.key, Date.now() + 1000, 50).find((m) => m.id === "tl-old")?.text, "chat from The Lounge days");
		// …and when they are online
		handleCommand(net, net.buffers.get("*server*"), "/query " + NICK, {});
		await wait();
		ircd.send(`:mock.server 303 Kestrel :${NICK}`);
		await wait();
		assert.ok(events.some((e) => e.t === "msg" && e.bufId === b.id && e.msg.text === `${NICK} is online`));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/whois for someone offline opens no window and shows WHOWAS instead", async () => {
	const { ircd, net, events } = await setup();
	try {
		events.length = 0;
		const server = net.buffers.get("*server*");
		handleCommand(net, server, "/whois " + NICK, {});
		await ircd.waitFor((m) => m.command === "WHOIS");
		assert.ok(!net.getBuffer(NICK), "no window yet");
		ircd.send(`:mock.server 401 Kestrel ${NICK} :No such nick/channel`);
		ircd.send(`:mock.server 318 Kestrel ${NICK} :End of /WHOIS list.`);
		await wait();
		assert.ok(!net.getBuffer(NICK), "still no window");
		assert.ok(!events.some((e) => e.t === "focus"));
		const ww = await ircd.waitFor((m) => m.command === "WHOWAS");
		assert.deepEqual(ww.params, [NICK, "1"], "asks who last used the nick");
		ircd.send(`:mock.server 406 Kestrel ${NICK} :There was no such nickname`);
		ircd.send(`:mock.server 369 Kestrel ${NICK} :End of WHOWAS`);
		await wait();
		assert.ok(events.some((e) => e.t === "msg" && e.bufId === server.id && e.msg.text.startsWith(`No record of ${NICK}`)));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/whois for someone online opens their conversation with the details", async () => {
	const { ircd, net, events } = await setup();
	try {
		events.length = 0;
		handleCommand(net, net.buffers.get("*server*"), "/whois " + NICK, {});
		await ircd.waitFor((m) => m.command === "WHOIS");
		ircd.send(`:mock.server 311 Kestrel ${NICK} ident host.example * :Real Name`);
		ircd.send(`:mock.server 318 Kestrel ${NICK} :End of /WHOIS list.`);
		await wait();
		const b = net.getBuffer(NICK);
		assert.ok(b, "window opened");
		assert.ok(events.some((e) => e.t === "focus" && e.bufId === b.id));
		assert.ok(events.some((e) => e.t === "msg" && e.bufId === b.id && e.msg.type === "whois"));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/whois on your own nick shows the card where you typed it (not the hidden server window)", async () => {
	const { ircd, net, events } = await setup();
	try {
		ircd.send(":Kestrel!k@h JOIN #chat");
		await wait();
		const chan = net.getBuffer("#chat");
		events.length = 0;
		handleCommand(net, chan, "/whois Kestrel", {});
		await ircd.waitFor((m) => m.command === "WHOIS" && m.params[0] === "Kestrel");
		ircd.send(":mock.server 311 Kestrel Kestrel k host.example * :Me myself");
		ircd.send(":mock.server 318 Kestrel Kestrel :End of /WHOIS list.");
		await wait();
		assert.ok(!net.getBuffer("Kestrel") || net.getBuffer("Kestrel") === chan, "no DM with yourself");
		const card = events.find((e) => e.t === "msg" && e.msg.type === "whois");
		assert.ok(card, "a card");
		assert.equal(card.bufId, chan.id, "in the channel it was typed in");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("notify list: kept, watched with MONITOR, online/offline announced (online is a highlight)", async () => {
	const { ircd, net, events } = await setup();
	try {
		const server = net.buffers.get("*server*");
		events.length = 0;
		handleCommand(net, server, "/notify Friend", {});
		assert.deepEqual(net.config.notify, ["Friend"]);
		const add = await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+");
		assert.equal(add.params[1], "Friend");
		assert.ok(events.some((e) => e.t === "network"), "browsers get the new list");
		handleCommand(net, server, "/notify friend", {});
		await wait();
		assert.ok(events.some((e) => e.t === "msg" && /already on your notify list/.test(e.msg.text)));
		assert.deepEqual(net.config.notify, ["Friend"], "no duplicates, whatever the case");

		const notes = () => events.filter((e) => e.t === "msg" && e.msg.type === "notify").map((e) => [e.msg.text, !!e.msg.highlight]);
		ircd.send(":mock.server 731 Kestrel :Friend"); // offline when we start watching: nothing to say
		ircd.send(":mock.server 730 Kestrel :Friend!f@host");
		ircd.send(":mock.server 730 Kestrel :Friend!f@host"); // repeated: said once
		ircd.send(":mock.server 731 Kestrel :Friend");
		ircd.send(":mock.server 730 Kestrel :Stranger!s@host"); // a DM partner, not on the list
		await wait();
		assert.deepEqual(notes(), [["Friend is online", true], ["Friend has gone offline", false]]);

		// Coming online under another nick, then changing to theirs: whatever order MONITOR's 730 and the
		// NICK arrive in, they end up online (the moved record mustn't bring the old nick's "offline")
		ircd.send(":mock.server 731 Kestrel :FriendAlt"); // an alt nick watched (DM open), reported offline
		ircd.send(":mock.server 730 Kestrel :Friend!f@host");
		ircd.send(":FriendAlt!f@host NICK Friend");
		await wait();
		assert.equal(net.getUser("Friend")?.online, true, "online after 730 then NICK");
		ircd.send(":mock.server 731 Kestrel :Friend");
		await wait();
		assert.equal(net.getUser("Friend")?.online, false);

		events.length = 0;
		handleCommand(net, server, "/notify", {});
		await wait();
		assert.ok(events.some((e) => e.t === "msg" && /Notify list \(1\).*offline: Friend/.test(e.msg.text)));
		handleCommand(net, server, "/notify -r Friend", {});
		const del = await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "-");
		assert.equal(del.params[1], "Friend");
		assert.deepEqual(net.config.notify, []);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("channels can be rearranged: the order is saved, used for joining, and kept across a rename", async () => {
	const { net, ircd, events } = await setup();
	try {
		for (const c of ["#alpha", "#bravo", "#charlie"]) ircd.send(`:Kestrel!k@h JOIN ${c}`);
		await wait();
		net.config.autojoin = ["#alpha", "#bravo", "#charlie"];
		events.length = 0;
		net.setBufferOrder(["#charlie", "#alpha", "*server*", "#charlie", "#bravo"]);
		assert.deepEqual(net.config.bufferOrder, ["#charlie", "#alpha", "#bravo"], "duplicates and the server window dropped");
		assert.deepEqual(net.config.autojoin, ["#charlie", "#alpha", "#bravo"], "joined in that order from now on");
		assert.deepEqual(events.find((e) => e.t === "network")?.network.config.bufferOrder, ["#charlie", "#alpha", "#bravo"], "browsers are told");
		net.renameBuffer(net.getBuffer("#alpha"), "#apple");
		assert.deepEqual(net.config.bufferOrder, ["#charlie", "#apple", "#bravo"], "a renamed channel keeps its place");
		assert.ok(!("bufferOrder" in (net.publicConfig().sasl || {})));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a /whois is collected whole — including what IRC operators see and lines Orivel doesn't know", async () => {
	const { net, ircd, events } = await setup();
	try {
		const N = "{bright`star}TK";
		handleCommand(net, net.buffers.get("*server*"), "/whois " + N, {});
		await ircd.waitFor((m) => m.command === "WHOIS");
		for (const line of [
			`311 Kestrel ${N} myname CA4AF80D.A058B9C7.CB173D51.IP * :Bright Star`,
			`379 Kestrel ${N} :is using modes +iwxz +cFkqsv`,
			`378 Kestrel ${N} :is connecting from *@cpc1-brig.cable.virginm.net 172.115.93.47`,
			`307 Kestrel ${N} :is identified for this nick`,
			`319 Kestrel ${N} :@#help ?#opers-secret +#chat`,
			`312 Kestrel ${N} irc2.example.net :Example Chatters`,
			`313 Kestrel ${N} :is a Network Administrator`,
			`320 Kestrel ${N} :is a Server Owner`,
			`301 Kestrel ${N} :making tea`,
			`671 Kestrel ${N} :is using a Secure Connection [TLSv1.3-TLS_CHACHA20_POLY1305_SHA256]`,
			`276 Kestrel ${N} :has client certificate fingerprint 3b2a…e9`,
			`344 Kestrel ${N} GB :is connecting from United Kingdom`,
			`569 Kestrel ${N} 5089 :is connecting from AS5089 [Virgin Media]`,
			`330 Kestrel ${N} brightstar :is logged in as`,
			`317 Kestrel ${N} 93784 1764300000 :seconds idle, signon time`,
			`399 Kestrel ${N} :is using a webirc gateway`,
			`350 Kestrel ${N} gw.example.org 198.51.100.7 :is connecting via a WebIRC gateway`,
			`318 Kestrel ${N} :End of /WHOIS list.`,
		])
			ircd.send(":irc1.example.net " + line);
		await wait(300);
		const m = events.filter((e) => e.t === "msg" && e.msg.type === "whois").pop()?.msg;
		assert.ok(m, "one whois result");
		const w = m.extra;
		assert.equal(w.realname, "Bright Star");
		assert.equal(w.modes, "+iwxz +cFkqsv");
		assert.equal(w.connectingFrom, "*@cpc1-brig.cable.virginm.net 172.115.93.47");
		assert.equal(w.registered, true);
		assert.equal(w.channels, "@#help ?#opers-secret +#chat");
		assert.equal(w.server, "irc2.example.net");
		assert.equal(w.operator, "is a Network Administrator");
		assert.deepEqual(w.extra, ["is a Server Owner"]);
		assert.equal(w.away, "making tea");
		assert.equal(w.secureInfo, "is using a Secure Connection [TLSv1.3-TLS_CHACHA20_POLY1305_SHA256]");
		assert.equal(w.certfp, "3b2a…e9");
		assert.equal(w.country, "United Kingdom (GB)");
		assert.equal(w.asn, "AS5089 [Virgin Media]");
		assert.equal(w.account, "brightstar");
		assert.equal(w.idle, 93784);
		assert.equal(w.signon, 1764300000 * 1000);
		assert.deepEqual(w.other, ["is using a webirc gateway"], "unknown lines kept, not sent to the server window");
		assert.deepEqual(Object.keys(w.meta || {}), [], "WHOIS lines never become profile fields");
		assert.ok(!net.getUser(N)?.meta?.["gw.example.org"] && !net.getUser(N)?.meta?.["webirc"]);
		assert.match(m.text, /idle 1 day, 2 hours, 3 minutes, 4 seconds/);
		assert.ok(!events.some((e) => e.t === "msg" && e.bufId.endsWith("*server*") && /webirc/.test(e.msg.text)));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("history imported with rfc1459 keys is found on an ascii-casemapping server ([Kel] vs {kel})", async () => {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cm-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		focus() {},
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	ircd.casemapping = "ascii";
	const port = await ircd.listen();
	// As The Lounge import left it: keys folded rfc1459-style; a query window open for [Kel].
	const net = new Network(s, { id: "n1", name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel", queries: ["[Kel]"], autojoin: ["#a[b]"] });
	s.store.insert("alice", "n1", "{kel}", { id: "i1", time: 1000, type: "message", nick: "[Kel]", text: "old dm" });
	s.store.insert("alice", "n1", "{kel}", { id: "i2", time: 1001, type: "message", nick: "Kestrel", text: "my reply", self: true });
	s.store.insert("alice", "n1", "{other}", { id: "i3", time: 1002, type: "message", nick: "{Other}", text: "really braces" });
	s.store.insert("alice", "n1", "#a{b}", { id: "i4", time: 1003, type: "message", nick: "x", text: "chan" });
	try {
		net.connect();
		await ircd.waitFor((m) => m.command === "JOIN");
		await wait(300);
		assert.equal(net.config.casemapping, "ascii");
		const q = net.getBuffer("[Kel]");
		assert.equal(q.key, "[kel]");
		const texts = s.store.before("alice", "n1", "[kel]", 5000, 10).map((m) => m.text).sort();
		assert.deepEqual(texts, ["my reply", "old dm"]);
		assert.equal(s.store.before("alice", "n1", "{other}", 5000, 10).length, 1, "a real {Other} keeps its history");
		assert.equal(s.store.before("alice", "n1", "#a[b]", 5000, 10).length, 1);
		// Offline afterwards, the window still has the same key.
		net.conn.quit();
		await wait(100);
		const again = new Network(s, net.config);
		assert.equal(again.getBuffer("[Kel]").key, "[kel]");
	} finally {
		net.conn?.quit();
		await ircd.close();
	}
});

test("a labeled /whois (UnrealIRCd with labeled-response) shows only the card, not every line too", async () => {
	const { net, ircd, events } = await setup();
	try {
		const N = "StAnger";
		const buf = net.getBuffer(N, true) || net.buffers.get("*server*");
		handleCommand(net, buf, "/whois " + N, {});
		const sent = await ircd.waitFor((m) => m.command === "WHOIS");
		const label = sent.tags?.label;
		assert.ok(label, "whois is sent with a label");
		const S = ":irc2.example.net ";
		ircd.send(`@label=${label} ${S}BATCH +w1 labeled-response`);
		for (const line of [
			`311 Kestrel ${N} StAnger 7BE483BC.53A3960F.7FDFE410.IP * :StAnger`,
			`379 Kestrel ${N} :is using modes +iwxz`,
			`378 Kestrel ${N} :is connecting from *@95.214.228.39 95.214.228.39`,
			`312 Kestrel ${N} irc2.example.net :74.208.142.179`,
			`671 Kestrel ${N} :is using a Secure Connection [TLSv1.2/SECP521R1/ECDHE-ECDSA-AES256-GCM-SHA384]`,
			`320 Kestrel ${N} :is shunned`,
			`344 Kestrel ${N} GB :is connecting from United Kingdom`,
			`569 Kestrel ${N} 201838 :is connecting from AS201838 [Community Fibre Limited]`,
			`317 Kestrel ${N} 4331 1795946174 :seconds idle, signon time`,
			`318 Kestrel ${N} :End of /WHOIS list.`,
		])
			ircd.send(`@batch=w1 ${S}${line}`);
		ircd.send(`${S}BATCH -w1`);
		await wait(400);
		const msgs = events.filter((e) => e.t === "msg").map((e) => e.msg);
		const whois = msgs.filter((m) => m.type === "whois");
		assert.equal(whois.length, 1, "one card");
		const stray = msgs.filter((m) => m.type !== "whois" && /connecting from|seconds idle|is shunned|Secure Connection|using modes/.test(m.text || ""));
		assert.deepEqual(stray.map((m) => m.text), [], "no raw whois lines alongside the card");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("server notices: your highlight rules apply (but your nick alone doesn't)", async () => {
	const { net, ircd, events } = await setup();
	try {
		net.session.settings.highlightRules = [{ id: "r1", pattern: "did a /whois on you", mode: "word", enabled: true }];
		net.session.highlighter = null;
		await wait(200);
		ircd.send(":irc1.example.net NOTICE Kestrel :*** i (i@gw.example.org) did a /whois on you.");
		ircd.send(":irc1.example.net NOTICE Kestrel :*** Kestrel (k@host) is now an operator");
		await wait(300);
		const got = events.filter((e) => e.t === "msg" && e.bufId.endsWith("*server*") && e.msg.type === "notice").map((e) => [e.msg.text.slice(0, 20), !!e.msg.highlight]);
		assert.deepEqual(got, [["*** i (i@gw.example.", true], ["*** Kestrel (k@host)", false]]);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a /whois fills in the user's ident/host (so oper actions can use an IRCCloud uid)", async () => {
	const { net, ircd, events } = await setup();
	try {
		const N = "MentalMagic";
		handleCommand(net, net.buffers.get("*server*"), "/whois " + N, {});
		await ircd.waitFor((m) => m.command === "WHOIS");
		ircd.send(`:irc.example.net 311 Kestrel ${N} uid165650 FB467D2:FAF07333:E1B65E93:IP * :Ron Smith`);
		ircd.send(`:irc.example.net 378 Kestrel ${N} :is connecting from *@id-165650.hampstead.irccloud.com 2a03:5180:f:4:0:0:2:8712`);
		ircd.send(`:irc.example.net 318 Kestrel ${N} :End of /WHOIS list.`);
		await wait(300);
		const u = net.getUser(N);
		assert.equal(u.user, "uid165650");
		assert.equal(u.host, "FB467D2:FAF07333:E1B65E93:IP");
		assert.equal(u.ip, "2a03:5180:f:4:0:0:2:8712");
		assert.equal(u.realHost, "id-165650.hampstead.irccloud.com");
		const pushed = events.filter((e) => e.t === "user" && e.user.nick === N).at(-1);
		assert.equal(pushed.user.user, "uid165650", "browser is told too");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("NAMES: ~ & @ % + ranks are parsed even before PREFIX is known, and stray '~@nick' entries are repaired", async () => {
	const { net, ircd } = await setup();
	try {
		net.conn.prefixModes = [{ mode: "o", symbol: "@" }, { mode: "v", symbol: "+" }]; // as if PREFIX wasn't seen
		ircd.send(":Kestrel!u@h JOIN #ranks");
		ircd.send(":srv 353 Kestrel = #ranks :@TexasKilt &@NumbLeg ~@Luxey %Half +pixie Kestrel");
		ircd.send(":srv 366 Kestrel #ranks :End");
		await wait(300);
		const m = Object.fromEntries(net.getBuffer("#ranks").members);
		assert.deepEqual([m.texaskilt, m.numbleg, m.luxey, m.half, m.pixie], ["o", "ao", "qo", "h", "v"]);
		// An entry recorded the old way gets fixed up.
		net.getBuffer("#ranks").members.set("&@oldnick", "");
		net.fixMemberPrefixes();
		assert.equal(net.getBuffer("#ranks").members.get("oldnick"), "ao");
		assert.ok(!net.getBuffer("#ranks").members.has("&@oldnick"));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("guests never see WebIRC gateway lines in a WHOIS", async () => {
	const { net, ircd, events } = await setup();
	try {
		net.session.guest = true;
		const N = "ExampleChat1658";
		handleCommand(net, net.buffers.get("*server*"), "/whois " + N, {});
		await ircd.waitFor((m) => m.command === "WHOIS");
		for (const line of [
			`311 Kestrel ${N} ExampleChat165 CBF7230A.49FC1947.B1289A9B.IP * :${N}`,
			`350 Kestrel ${N} gw.example.org 198.51.100.7 :is connecting via a WebIRC gateway`,
			`399 Kestrel ${N} :is using a webirc gateway`,
			`318 Kestrel ${N} :End of /WHOIS list.`,
		])
			ircd.send(":irc1.example.net " + line);
		await wait(300);
		const m = events.filter((e) => e.t === "msg" && e.msg.type === "whois").pop()?.msg;
		assert.ok(m);
		assert.ok(!JSON.stringify(m).match(/gw\.example|198\.51|webirc/i), JSON.stringify(m.extra));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a DM follows its partner's nick change: renamed, watched under the new nick", async () => {
	const { ircd, net, events } = await setup();
	try {
		const server = net.buffers.get("*server*");
		handleCommand(net, server, "/query lucy", {});
		await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+" && /lucy/i.test(m.params[1]));
		const seen = [];
		const watch = ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "-" && seen.push(m) && true);
		ircd.send(":lucy!l@host NICK lucy-working");
		const add = await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+" && m.params[1] === "lucy-working");
		assert.ok(add, "the new nick is watched");
		const del = await watch;
		assert.equal(del.params[1], "lucy", "the old one isn't (not on the notify list)");
		assert.ok(!net.buffers.has(net.fold("lucy")) && net.buffers.get(net.fold("lucy-working"))?.type === "query", "window renamed");
		assert.ok(events.some((e) => e.t === "msg" && e.msg.type === "nick" && e.msg.text === "lucy-working"));

		// Changing to a nick that already has a window: both windows get the note, nothing is merged
		handleCommand(net, server, "/query lucy-away", {});
		await wait();
		events.length = 0;
		ircd.send(":lucy-working!l@host NICK lucy-away");
		await wait();
		const noted = events.filter((e) => e.t === "msg" && e.msg.type === "nick").map((e) => e.bufId.split("/").pop());
		assert.deepEqual(noted.sort(), [net.fold("lucy-away"), net.fold("lucy-working")].sort());
		assert.ok(net.buffers.has(net.fold("lucy-working")) && net.buffers.has(net.fold("lucy-away")), "both kept");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("channels you left stay left after a reconnect (their windows and history are kept)", async () => {
	const { ircd, net } = await setup();
	try {
		const server = net.buffers.get("*server*");
		handleCommand(net, server, "/join #stay", {});
		handleCommand(net, server, "/join #leave", {});
		await ircd.waitFor((m) => m.command === "JOIN" && /#leave/.test(m.params[0]));
		ircd.send(":Kestrel!k@host JOIN #stay");
		ircd.send(":Kestrel!k@host JOIN #leave");
		await wait();
		ircd.send(":Kestrel!k@host PART #leave :bye");
		await wait();
		assert.ok(net.buffers.has(net.fold("#leave")), "the window stays");
		assert.deepEqual(net.config.parted, ["#leave"]);
		// Reconnect: the server sees a new registration and JOINs
		const joins = [];
		const seen = ircd.received.length;
		net.disconnect();
		await wait(200);
		net.connect();
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(400);
		for (const m of ircd.received.slice(seen)) if (m.command === "JOIN") joins.push(...m.params[0].split(","));
		assert.ok(joins.includes("#stay"), "rejoined: " + joins);
		assert.ok(!joins.includes("#leave"), "not rejoined: " + joins);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("closing or leaving a channel updates the browser's copy of the lists; channel passwords stay apart", async () => {
	const { ircd, net, events } = await setup();
	try {
		const server = net.buffers.get("*server*");
		const lastNetwork = () => events.filter((e) => e.t === "network").pop()?.network?.config || events.filter((e) => e.t === "network").pop()?.network;
		handleCommand(net, server, "/join #gone", {});
		handleCommand(net, server, "/join #secret hunter2", {});
		const j = await ircd.waitFor((m) => m.command === "JOIN" && m.params[0] === "#secret");
		assert.equal(j.params[1], "hunter2", "the password is sent with its channel");
		assert.equal(net.buffers.get(net.fold("#secret"))?.key, net.fold("#secret"), "the window keeps its identity");
		ircd.send(":Kestrel!k@host JOIN #gone");
		ircd.send(":Kestrel!k@host JOIN #secret");
		await wait();
		events.length = 0;
		handleCommand(net, net.buffers.get(net.fold("#gone")), "/close", {});
		await wait();
		const n = events.filter((e) => e.t === "network").pop();
		assert.ok(n, "the browser is sent the network again");
		assert.ok(!JSON.stringify(n).includes("#gone"), "without the closed channel");
		// Reconnect: only #secret has a password, and nobody gets their own name as one
		const seen = ircd.received.length;
		net.disconnect();
		await wait(200);
		net.connect();
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(400);
		const rejoin = ircd.received.slice(seen).filter((m) => m.command === "JOIN");
		const pairs = rejoin.flatMap((m) => { const c = m.params[0].split(","), k = (m.params[1] || "").split(","); return c.map((x, i) => [x, k[i] || ""]); });
		assert.deepEqual(pairs.filter(([c]) => c === "#secret"), [["#secret", "hunter2"]]);
		assert.ok(!pairs.some(([c, k]) => k && k === c.toLowerCase()), "no channel sent its own name as a password: " + JSON.stringify(pairs));
		assert.ok(!pairs.some(([c]) => c === "#gone"), "a closed channel isn't rejoined");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});


test("/whowas shows a card, with what IRC operators see (UnrealIRCd 6 format)", async () => {
	const { net, ircd, events } = await setup();
	try {
		ircd.send(":Kestrel!k@h JOIN #chat");
		await wait();
		const chan = net.getBuffer("#chat");
		const N = "{vivid}TSP";
		events.length = 0;
		handleCommand(net, chan, "/whowas " + N, {});
		await ircd.waitFor((m) => m.command === "WHOWAS" && m.params[0] === N);
		for (const line of [
			`314 Kestrel ${N} uid462638 20DD5AB1:DCF96115:E1B65E93:IP * :heavenly dreams`,
			`378 Kestrel ${N} :was connecting from uid462638@2001:db8::5 2001:db8::5`,
			`344 Kestrel ${N} GB :was connecting from United Kingdom`,
			`569 Kestrel ${N} 5089 :was connecting from AS5089 [Virgin Media]`,
			`330 Kestrel ${N} vivid :was logged in as`,
			`312 Kestrel ${N} irc1.example.net :Mon Dec 14 21:03:11 2026`,
			`369 Kestrel ${N} :End of WHOWAS`,
		])
			ircd.send(":irc1.example.net " + line);
		await wait(300);
		const cards = events.filter((e) => e.t === "msg" && e.msg.type === "whois");
		assert.equal(cards.length, 1);
		assert.equal(cards[0].bufId, chan.id, "shown where it was asked");
		const w = cards[0].msg.extra;
		assert.equal(w.whowas, true);
		assert.equal(w.user, "uid462638");
		assert.equal(w.realname, "heavenly dreams");
		assert.equal(w.connectingFrom, "uid462638@2001:db8::5 2001:db8::5");
		assert.equal(w.country, "United Kingdom (GB)");
		assert.equal(w.asn, "AS5089 [Virgin Media]");
		assert.equal(w.account, "vivid");
		assert.equal(w.server, "irc1.example.net");
		assert.equal(w.signoff, "Mon Dec 14 21:03:11 2026");
		assert.ok(!net.whoisPending.has(net.fold(N)), "nothing left half-collected as a WHOIS");

		events.length = 0;
		handleCommand(net, chan, "/whowas nobody", {});
		await ircd.waitFor((m) => m.command === "WHOWAS" && m.params[0] === "nobody");
		ircd.send(":irc1.example.net 406 Kestrel nobody :There was no such nickname");
		ircd.send(":irc1.example.net 369 Kestrel nobody :End of WHOWAS");
		await wait(200);
		const err = events.find((e) => e.t === "msg" && e.msg.type === "error");
		assert.equal(err?.bufId, chan.id);
		assert.ok(!events.some((e) => e.t === "msg" && e.msg.type === "whois"));
	} finally {
		net.disconnect?.();
		await ircd.close();
	}
});
