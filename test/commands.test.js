import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { MockIrcd } from "./mock-ircd.js";

function session() {
	const events = [];
	return {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cmd-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
}

test("unknown commands: explains a disconnected network instead of 'Unknown command'", () => {
	const s = session();
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", nick: "me", autoconnect: false });
	handleCommand(net, net.buffers.get("*server*"), "/modules");
	const msg = s.events.filter((e) => e.t === "msg").at(-1).msg;
	assert.match(msg.text, /Example Chat isn't connected, so \/modules wasn't sent/);
	assert.match(msg.text, /Connect automatically/);
	assert.doesNotMatch(msg.text, /Unknown command/);
});

test("unknown commands are passed to the server when connected; server's 421 is attributed", async () => {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "me" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await new Promise((r) => setTimeout(r, 100));
		handleCommand(net, net.buffers.get("*server*"), "/modules -all");
		const sent = await ircd.waitFor((m) => m.command === "MODULES");
		assert.deepEqual(sent.params, ["-all"]);
		ircd.send(":mock.server 421 me FOO :Unknown command");
		await new Promise((r) => setTimeout(r, 100));
		assert.ok(s.events.some((e) => e.t === "msg" && /The server doesn't know the command FOO/.test(e.msg.text)));
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/modules and /module map to the right command for the IRCd", async () => {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "me" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await new Promise((r) => setTimeout(r, 100));
		net.ircdVersion = "UnrealIRCd-6.1.8";
		handleCommand(net, net.buffers.get("*server*"), "/modules");
		await ircd.waitFor((m) => m.command === "MODULE" && m.params.length === 0);
		net.ircdVersion = "InspIRCd-4.0";
		handleCommand(net, net.buffers.get("*server*"), "/module");
		await ircd.waitFor((m) => m.command === "MODULES");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/cs, /ns… count the service's notice as the reply (it isn't labeled), so no false 'No reply'", async () => {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "me" });
	net.requestTimeoutMs = 400;
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await new Promise((r) => setTimeout(r, 100));
		const noReply = () => s.events.filter((e) => e.t === "msg" && /No reply from the server/.test(e.msg.text));

		handleCommand(net, net.buffers.get("*server*"), "/cs AOP #help del Osprey");
		const sent = await ircd.waitFor((m) => m.command === "CS");
		assert.ok(sent.tags?.label, "tracked with a label");
		// Services answer with a plain notice: no label, no ACK.
		ircd.send(":ChanServ!services@services.example NOTICE me :Osprey deleted from #help AOP list.");
		await new Promise((r) => setTimeout(r, 600));
		assert.equal(noReply().length, 0, "the notice was the reply");
		assert.ok(s.events.some((e) => e.t === "msg" && /deleted from #help AOP list/.test(e.msg.text)), "and it's shown");

		// Long form, and a notice from someone else doesn't count.
		handleCommand(net, net.buffers.get("*server*"), "/nickserv info me");
		await ircd.waitFor((m) => m.command === "NICKSERV");
		ircd.send(":bob!b@h NOTICE me :hi");
		await new Promise((r) => setTimeout(r, 600));
		assert.equal(noReply().length, 0, "no 'No reply' notices at all any more");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
