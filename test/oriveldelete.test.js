import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { peerDelete } from "../server/index.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

// Two Orivel accounts on one Orivel installation, like "Kestrel" and "i"
function installation() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-peer-"));
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	const server = { sessions: new Map(), avatarUrl: (u) => u, webircFor: () => null };
	server.peerDelete = peerDelete;
	const session = (username) => {
		const events = [];
		const s = { username, store, settings: {}, server, networks: new Map(), events, broadcast: (e) => events.push(e), save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {} };
		server.sessions.set(username, s);
		return s;
	};
	return { server, session };
}

test("Delete for Orivel users: applied to everyone on this Orivel server, nothing sent over IRC", async () => {
	const { session } = installation();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const sk = session("kel");
	const si = session("ivan");
	const kel = new Network(sk, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	const eye = new Network(si, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "i" });
	sk.networks.set(kel.id, kel);
	si.networks.set(eye.id, eye);
	kel.connect();
	eye.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(400);
		for (const n of [kel, eye]) n.conn.caps.enabled.delete("draft/message-redaction"); // like UnrealIRCd
		assert.equal(kel.features().orivelDelete, true);

		// Kestrel sends "i" an image in a DM (both connections see the line, with the same msgid)
		ircd.send("@msgid=k1 :Kestrel!k@h PRIVMSG i :https://example.com/pic.png");
		// …and both are in a channel with eve
		ircd.send(":Kestrel!k@h JOIN #chan");
		ircd.send(":i!i@h JOIN #chan");
		ircd.send(":eve!e@h JOIN #chan");
		ircd.send("@msgid=e1 :eve!e@h PRIVMSG #chan :eve says hi");
		ircd.send("@msgid=k2 :Kestrel!k@h PRIVMSG #chan :kel in channel");
		await wait();
		const get = (net, id) => net.store.get(net.uid, net.id, id)?.msg;
		assert.equal(get(eye, "k1").text, "https://example.com/pic.png");
		assert.equal(get(kel, "k1").self, true);
		const deleteLines = () => ircd.received.filter((m) => m.command === "TAGMSG" || m.command === "REDACT" || /ORIVEL/.test(m.params[1] || ""));

		// The menu's check: "i" has a copy, so the option is offered — and checking deletes nothing
		const check = peerDelete.call({ sessions: new Map([["kel", sk], ["ivan", si]]) }, kel, kel.getBuffer("i"), "k1", { dryRun: true });
		assert.equal(check.applied, 1);
		assert.equal(get(eye, "k1").redacted, undefined);
		// A DM to someone who isn't on this Orivel server (e.g. "driftwood" on IRCCloud): nobody has a copy, so no option
		kel.addMessage(kel.ensureBuffer("driftwood", "query"), { id: "r1zzzzzzzzzzzzzzzz", type: "message", nick: "Kestrel", self: true, text: "https://example.com/pic.png" });
		assert.equal(peerDelete.call({ sessions: new Map([["kel", sk], ["ivan", si]]) }, kel, kel.getBuffer("driftwood"), "r1zzzzzzzzzzzzzzzz", { dryRun: true }).applied, 0);

		// Kestrel deletes the DM image
		const result = kel.redact(kel.getBuffer("i"), "k1");
		assert.deepEqual([result.ok, result.candidates, result.applied], [true, 1, 1]);
		await wait();
		assert.ok(get(kel, "k1").redacted, "gone for Kestrel");
		assert.equal(get(eye, "k1").redacted?.by, "Kestrel", "gone for i");
		assert.equal(get(eye, "k1").text, "");
		const upd = si.events.find((e) => e.t === "msg-update" && e.msg.id === "k1");
		assert.equal(upd?.bufId, eye.getBuffer("Kestrel").id, "i's open window updates live");
		assert.equal(deleteLines().length, 0, "nothing was sent to the IRC server");

		// Channel message too
		kel.redact(kel.getBuffer("#chan"), "k2");
		await wait();
		assert.ok(get(eye, "k2").redacted);

		// Kestrel can't delete eve's message…
		kel.redact(kel.getBuffer("#chan"), "e1");
		await wait();
		assert.equal(get(eye, "e1").redacted, undefined);
		const direct = peerDelete.call({ sessions: new Map([["ivan", si]]) }, kel, kel.getBuffer("#chan"), "e1");
		assert.equal(direct.applied, 0, "even when asked directly");
		assert.equal(direct.refused, 1);
		// …unless Kestrel is an operator of the channel
		ircd.send(":ChanServ!s@services MODE #chan +o Kestrel");
		await wait();
		kel.redact(kel.getBuffer("#chan"), "e1");
		await wait();
		assert.equal(get(eye, "e1").redacted?.by, "Kestrel");

		// "i" on a different server address, even with a long message ID and no network name, is never touched:
		// peers are matched by configured host and port only (the server's own claims prove nothing)
		const LONG = "WbT5TjYchtBN0S2H0LOEvE";
		const eye2 = new Network(si, { name: "Example Chatters - I", host: "irc.example.example", port: 6697, nick: "i" });
		si.networks.set(eye2.id, eye2);
		eye2.addMessage(eye2.ensureBuffer("Kestrel", "query"), { id: LONG, type: "message", nick: "Kestrel", user: "k", host: "h", text: "https://example.com/013.JPG" });
		ircd.send(`@msgid=${LONG} :Kestrel!k@h PRIVMSG i :https://example.com/013.JPG`);
		await wait();
		const r2 = kel.redact(kel.getBuffer("i"), LONG);
		assert.equal(get(eye2, LONG).redacted, undefined, "a different host is not trusted, whatever the message ID");
		assert.equal(r2.applied, 1, "only the connection to the same host (i, on the mock server)");
		// ...unless the administrator says those host names are one network (config sameNetwork)
		sk.server.config = { sameNetwork: [["127.0.0.1", "irc.example.example"]] };
		const r2b = peerDelete.call({ sessions: new Map([["kel", sk], ["ivan", si]]) }, kel, kel.getBuffer("i"), LONG);
		assert.equal(r2b.applied, 1, "now the other host counts too (the first was already done)");
		assert.equal(get(eye2, LONG).redacted?.by, "Kestrel");
		delete sk.server.config;
		// Once a network name is known (and remembered), a connection to a *different* network is skipped
		ircd.send(":mock.server 005 Kestrel NETWORK=example :are supported");
		await wait();
		assert.equal(kel.config.ircNetwork, "example", "remembered");
		const far = new Network(si, { name: "Elsewhere", host: "irc.elsewhere.example", port: 6697, nick: "i", ircNetwork: "ElseNet" });
		si.networks.set(far.id, far);
		const LONG2 = "Zq9fJ2kLmN8pQr4sTu6vWx";
		far.addMessage(far.ensureBuffer("Kestrel", "query"), { id: LONG2, type: "message", nick: "Kestrel", text: "elsewhere" });
		kel.store.insert(kel.uid, kel.id, "i", { id: LONG2, time: Date.now(), type: "message", nick: "Kestrel", self: true, text: "x" });
		const r3 = kel.redact(kel.getBuffer("i"), LONG2);
		assert.equal(get(far, LONG2).redacted, undefined);
		assert.ok(r3.otherNetworks >= 1);

		// An unrelated IRC network with the same message id is never touched
		const other = new Network(si, { name: "Other", host: "irc.elsewhere.example", port: 6697, nick: "i", ircNetwork: "OtherNet" });
		si.networks.set(other.id, other);
		other.addMessage(other.ensureBuffer("Kestrel", "query"), { id: "k9", type: "message", nick: "Kestrel", text: "different network" });
		kel.store.insert(kel.uid, kel.id, "i", { id: "k9", time: Date.now(), type: "message", nick: "Kestrel", self: true, text: "x" });
		kel.redact(kel.getBuffer("i"), "k9");
		await wait();
		assert.equal(get(other, "k9").redacted, undefined);
		assert.equal(deleteLines().length, 0, "still nothing sent over IRC");
	} finally {
		kel.disconnect();
		eye.disconnect();
		await ircd.close();
	}
});

test("optional over-IRC signal for other Orivel installations: tag if it survives, otherwise CTCP", async () => {
	const { session } = installation();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const s = session("kel");
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "me", orivelSignals: true });
	s.networks.set(net.id, net);
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait();
		net.conn.caps.enabled.delete("draft/message-redaction");
		net.tagProbeMs = 300;
		ircd.send(":me!u@h JOIN #chan");
		ircd.send(":mock.server 353 me = #chan :me bob @op");
		ircd.send("@msgid=m0 :me!u@h PRIVMSG #chan :one");
		ircd.send("@msgid=m1 :me!u@h PRIVMSG #chan :two");
		ircd.send("@msgid=b1 :bob!b@h PRIVMSG #chan :bob");
		ircd.send("@msgid=b2 :bob!b@h PRIVMSG #chan :bob again");
		await wait();
		const buf = net.getBuffer("#chan");
		const get = (id) => s.store.get("kel", net.id, id).msg;

		// The server strips the tag (no echo comes back) → CTCP fallback, remembered
		net.redact(buf, "m0");
		assert.equal((await ircd.waitFor((m) => m.command === "TAGMSG")).tags["+orivel/delete"], "m0");
		const c = await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[1] === "\x01ORIVEL DELETE m0\x01");
		assert.ok(c);
		assert.equal(net.conn.orivelTagOk, false);
		// A server that delivers it: the echo confirms, the tag is used from then on
		net.conn.orivelTagOk = undefined;
		net.redact(buf, "m1");
		await ircd.waitFor((m) => m.command === "TAGMSG" && m.tags["+orivel/delete"] === "m1");
		ircd.send("@+orivel/delete=m1 :me!u@h TAGMSG #chan");
		await wait(400);
		assert.equal(net.conn.orivelTagOk, true);
		assert.ok(!ircd.received.some((m) => m.params[1] === "\x01ORIVEL DELETE m1\x01"));

		// Receiving: the author's signal is applied and never displayed; others' is ignored
		ircd.send(":bob!b@h PRIVMSG #chan :\x01ORIVEL DELETE b1\x01");
		ircd.send(":eve!e@h PRIVMSG #chan :\x01ORIVEL DELETE b2\x01");
		ircd.send("@+orivel/delete=b2 :eve!e@h TAGMSG #chan");
		await wait();
		assert.equal(get("b1").redacted?.by, "bob");
		assert.equal(get("b2").redacted, undefined);
		assert.ok(!s.events.some((e) => e.t === "msg" && /ORIVEL/.test(e.msg.text)));
		assert.ok(!ircd.received.some((m) => m.command === "NOTICE" && /ORIVEL/.test(m.params[1] || "")));

		// Off by default: nothing goes over IRC
		net.config.orivelSignals = undefined;
		const n = ircd.received.filter((m) => m.command === "TAGMSG" || /ORIVEL/.test(m.params[1] || "")).length;
		ircd.send("@msgid=m2 :me!u@h PRIVMSG #chan :three");
		await wait();
		net.redact(buf, "m2");
		await wait(500);
		assert.ok(get("m2").redacted);
		assert.equal(ircd.received.filter((m) => m.command === "TAGMSG" || /ORIVEL/.test(m.params[1] || "")).length, n);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
