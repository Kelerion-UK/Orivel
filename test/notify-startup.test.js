// The notify list must be watched from the first connection after a start. Servers send 001 before 005
// (Modern IRC client protocol, "Connection Registration": RPL_WELCOME … then RPL_ISUPPORT), so at 001 a fresh
// connection doesn't know MONITOR is supported yet. 1.5.4 and earlier only tried at 001: after a restart the
// notify list was never watched (a reconnect worked, because the old connection's ISUPPORT was remembered).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

function session() {
	const events = [];
	return {
		events,
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-ns-")), "m.sqlite")),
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
}

test("a fresh start watches the notify list once the server says it supports MONITOR", async () => {
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const s = session();
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel", notify: ["Wren", "{bright`star}TK"] });
	try {
		net.connect();
		const mon = await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+");
		assert.deepEqual(mon.params[1].split(","), ["Wren", "{bright`star}TK"]);
		ircd.send(":mock.server 730 Kestrel :Wren!w@h,{bright`star}TK!b@h");
		await wait();
		assert.equal(net.getUser("Wren")?.online, true);
		assert.equal(net.getUser("{bright`star}TK")?.online, true);
		// later ISUPPORT lines (e.g. after a /version) don't send the list again
		const before = ircd.received.filter((m) => m.command === "MONITOR").length;
		ircd.send(":mock.server 005 Kestrel MONITOR=100 :are supported");
		await wait();
		assert.equal(ircd.received.filter((m) => m.command === "MONITOR").length, before);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a hot update repairs a connection that never sent its MONITOR list", async () => {
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(session(), { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel", notify: ["Wren"] });
	try {
		net.connect();
		await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+");
		const sent = () => ircd.received.filter((m) => m.command === "MONITOR" && m.params[0] === "+").length;
		const first = sent();
		delete net.monitorSynced; // as made by 1.5.4: the field doesn't exist
		net.hotAttach();
		await wait();
		assert.equal(sent(), first + 1, "sent again");
		net.hotAttach();
		await wait();
		assert.equal(sent(), first + 1, "only once");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
