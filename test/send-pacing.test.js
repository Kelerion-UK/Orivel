import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { MockIrcd, CAPS } from "./mock-ircd.js";

function session() {
	const events = [];
	return {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-pace-")), "m.sqlite")),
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A server without draft/multiline, like InspIRCd 3 or UnrealIRCd 6: a paste goes as one PRIVMSG per line.
const NO_MULTILINE = CAPS.replace(/draft\/multiline=\S+ ?/, "");

async function connected(fn) {
	const s = session();
	const ircd = new MockIrcd({ caps: NO_MULTILINE });
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "me" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(100);
		ircd.send(":me!u@h JOIN #c");
		await wait(50);
		net.conn.opts.sendGapMs = 150;
		await fn({ s, ircd, net, buf: net.getBuffer("#c") });
	} finally {
		net.disconnect();
		await ircd.close();
	}
}
const said = (ircd) => ircd.received.filter((m) => m.command === "PRIVMSG" && m.params[0] === "#c");

test("a long paste: the first 5 lines go at once, the rest one at a time, in order", async () => {
	await connected(async ({ s, ircd, net, buf }) => {
		const lines = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`);
		net.sendMessage(buf, lines.join("\n"));
		await wait(60);
		assert.equal(said(ircd).length, 5, "the burst");
		await wait(150 * 4 + 200);
		assert.deepEqual(
			said(ircd).map((m) => m.params[1]),
			lines,
		);
		const gaps = said(ircd).slice(5).map((m, i, a) => (i ? m.at - a[i - 1].at : null)).slice(1);
		for (const g of gaps) assert.ok(g >= 100, `spaced out (${g} ms)`);
		const note = s.events.find((e) => e.t === "msg" && /Sending 4 more lines/.test(e.msg.text));
		assert.ok(note, "says why the rest are waiting");
	});
});

test("normal chatting isn't held back", async () => {
	await connected(async ({ s, ircd, net, buf }) => {
		for (let i = 0; i < 4; i++) net.sendMessage(buf, "hello " + i);
		await wait(40);
		assert.equal(said(ircd).length, 4);
		assert.ok(!s.events.some((e) => e.t === "msg" && /Sending \d+ more lines/.test(e.msg.text)));
	});
});

test("lines still waiting when the connection drops aren't sent on the next one", async () => {
	await connected(async ({ ircd, net, buf }) => {
		net.conn.opts.sendGapMs = 400;
		net.sendMessage(buf, Array.from({ length: 8 }, (_, i) => `x${i}`).join("\n"));
		await wait(30);
		assert.equal(said(ircd).length, 5);
		ircd.sock.destroy();
		await wait(1500);
		assert.equal(said(ircd).length, 5);
		assert.equal(net.conn.pace, null);
	});
});
