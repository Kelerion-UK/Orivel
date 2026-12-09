// A guest's saved avatar and notify list are filed under their account AND the IRC network's name (NETWORK in 005).
// 005 follows 001, so a guest already logged in by SASL used to be looked up before the name was known: under the
// server's hostname instead, which found nothing. Servers that never send NETWORK still get theirs, at 376/422.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const AVATAR = "https://chat.example/uploads/av-abc/avatar.webp?v=1";

function guestSession(keyFor, storedKey) {
	return {
		username: "guest-1",
		guest: true,
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-gp-")), "m.sqlite")),
		settings: {},
		// the stored things exist only under the right key, as in OrivelServer.avatarDir (account + network name)
		server: {
			avatarUrl: (u) => u,
			webircFor: () => null,
			storedAvatar: (net) => (keyFor(net) === storedKey ? AVATAR : null),
			loadGuestNotify: (net) => (keyFor(net) === storedKey ? ["Pal"] : []),
		},
		broadcast() {},
		focus() {},
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		layoutsChanged() {},
	};
}
const keyOf = (net) => net.ircNetworkName() || net.config.host; // what avatarDir uses

async function visit(networkName, storedKey = networkName) {
	const ircd = new MockIrcd({ caps: "sasl message-tags server-time" });
	if (networkName) ircd.networkName = networkName;
	const port = await ircd.listen();
	const s = guestSession(keyOf, storedKey);
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Visitor", sasl: { mechanism: "PLAIN", account: "Acct", password: "hunter2" } });
	net.connect();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
	await wait(400);
	return { ircd, net };
}

test("a guest logged in by SASL gets their saved avatar and notify list back once the network name is known", async () => {
	const { ircd, net } = await visit("ExampleNet");
	try {
		assert.equal(net.conn.account, "Acct");
		assert.equal(net.config.metadata.avatar, AVATAR, "the saved avatar is back");
		assert.equal(net.getUser("Visitor").meta.avatar, AVATAR, "…and shown on their own card");
		assert.deepEqual(net.config.notify, ["Pal"], "the notify list too");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a server that never says NETWORK still restores them, once the welcome is over", async () => {
	// no NETWORK in 005: they're filed under the hostname, the only name there is
	const { ircd, net } = await visit(null, "127.0.0.1");
	try {
		assert.equal(net.ircNetworkName(), null);
		assert.equal(net.config.metadata.avatar, AVATAR);
		assert.deepEqual(net.config.notify, ["Pal"]);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a hot update repairs a guest connected before the fix", async () => {
	const { ircd, net } = await visit("ExampleNet");
	try {
		// state as 1.5.8 left it: looked up too early, found nothing, and never retried
		delete net.config.metadata.avatar;
		net.getUser("Visitor").meta = {};
		net.config.notify = [];
		net.notifyAccount = "Acct";
		net.hotAttach();
		await wait();
		assert.equal(net.config.metadata.avatar, AVATAR);
		assert.deepEqual(net.config.notify, ["Pal"]);
		const sets = ircd.received.filter((m) => m.command === "METADATA").length;
		net.hotAttach();
		await wait();
		assert.equal(ircd.received.filter((m) => m.command === "METADATA").length, sets, "only once");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
