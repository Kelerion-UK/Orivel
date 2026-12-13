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
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-nicksave-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		saves: 0,
		save() {
			this.saves++;
		},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function connected(fn) {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "mierin", username: "mierin" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(100);
		await fn({ s, ircd, net });
	} finally {
		net.disconnect();
		await ircd.close();
	}
}

test("/nick keeps the new nick for the next connection", async () => {
	await connected(async ({ s, ircd, net }) => {
		handleCommand(net, net.buffers.get("*server*"), "/nick lasairin");
		await ircd.waitFor((m) => m.command === "NICK" && m.params[0] === "lasairin");
		ircd.send(":mierin!u@h NICK :lasairin");
		await wait(100);
		assert.equal(net.nick, "lasairin");
		assert.equal(net.config.nick, "lasairin");
		assert.ok(s.saves > 0);
		assert.equal(net.config.username, "mierin");
	});
});

test("a rename you didn't ask for isn't kept", async () => {
	await connected(async ({ ircd, net }) => {
		ircd.send(":mierin!u@h NICK :Guest4821"); // services' "you didn't identify"
		await wait(100);
		assert.equal(net.nick, "Guest4821");
		assert.equal(net.config.nick, "mierin");
	});
});

test("a /nick the server refuses isn't kept by a later rename", async () => {
	await connected(async ({ ircd, net }) => {
		handleCommand(net, net.buffers.get("*server*"), "/nick lasairin");
		await ircd.waitFor((m) => m.command === "NICK" && m.params[0] === "lasairin");
		ircd.send(":mock.server 433 mierin lasairin :Nickname is already in use");
		ircd.send(":mierin!u@h NICK :Guest4821");
		await wait(100);
		assert.equal(net.config.nick, "mierin");
	});
});
