// Installation add-ons on the server (server/addons.js) and the DM window following someone's nick change.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { addons, addonRequest, addonServiceAlias, channelMessage, tellAddons } from "../server/addons.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function setup() {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-addon-")), "m.sqlite")),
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
	return { s, ircd, net, events };
}

test("a broken add-on is skipped; the others still hear the message", () => {
	const heard = [];
	const broken = { onChannelMessage: () => { throw new Error("boom"); } };
	const fine = { onChannelMessage: (ctx) => heard.push(ctx.text) };
	const quiet = console.error;
	console.error = () => {};
	try {
		channelMessage({ text: "hi" }, [broken, {}, fine]);
	} finally {
		console.error = quiet;
	}
	assert.deepEqual(heard, ["hi"]);
});

test("add-ons hear live channel messages only (not DMs), and can make a DM follow a nick change", async () => {
	const { ircd, net } = await setup();
	const heard = [];
	// a made-up add-on: a relay bot announces "old -> new" nick changes in #relay
	const relay = {
		onChannelMessage(ctx) {
			heard.push([ctx.buffer.name, ctx.nick, ctx.text]);
			const m = ctx.nick === "relaybot" && ctx.buffer.name === "#relay" && /^(\S+) -> (\S+)$/.exec(ctx.text);
			if (m) ctx.net.followQueryNick(m[1], m[2]);
		},
	};
	addons.push(relay);
	try {
		handleCommand(net, net.buffers.get("*server*"), "/query lucy", {});
		await wait();
		const dm = net.getBuffer("lucy");
		assert.ok(dm);
		ircd.send(":Kestrel!k@h JOIN #relay");
		ircd.send(":someone!s@h PRIVMSG Kestrel :a DM");
		ircd.send(":relaybot!r@h PRIVMSG #relay :lucy -> lucy-working");
		await wait();
		assert.deepEqual(heard, [["#relay", "relaybot", "lucy -> lucy-working"]], "the DM wasn't passed on");
		assert.equal(net.getBuffer("lucy"), undefined);
		assert.equal(net.getBuffer("lucy-working"), dm, "the same window, renamed");
		assert.equal(dm.name, "lucy-working");
	} finally {
		addons.splice(addons.indexOf(relay), 1);
		net.disconnect();
		await ircd.close();
	}
});

test("followQueryNick: no DM open, or a window for the new nick already open", async () => {
	const { ircd, net } = await setup();
	try {
		assert.equal(net.followQueryNick("nobody", "somebody"), false);
		assert.equal(net.getBuffer("somebody"), undefined, "no window is opened");
		handleCommand(net, net.buffers.get("*server*"), "/query lucy", {});
		handleCommand(net, net.buffers.get("*server*"), "/query lucy-working", {});
		await wait();
		const a = net.getBuffer("lucy");
		const b = net.getBuffer("lucy-working");
		assert.equal(net.followQueryNick("lucy", "lucy-working"), true);
		assert.equal(net.getBuffer("lucy"), a, "both windows stay");
		assert.equal(net.getBuffer("lucy-working"), b);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("plain hooks: a broken add-on is skipped, the first that answers true stops the rest", () => {
	const heard = [];
	const list = [{ onLine: () => { throw new Error("broken"); } }, { other: 1 }, { onLine: () => (heard.push("a"), true) }, { onLine: () => heard.push("b") }];
	assert.equal(tellAddons("onLine", {}, list), true);
	assert.deepEqual(heard, ["a"]);
	assert.equal(tellAddons("onLogin", {}, list), false);
	assert.equal(tellAddons("onLine", {}, []), false);
});

test("a page's request goes to the add-on it names, and only that one", async () => {
	const list = [{ name: "clock", onRequest: ({ m }) => ({ ok: true, text: m.q }) }, { name: "bad", onRequest: () => Promise.reject(new Error("x")) }, { name: "deaf" }];
	assert.deepEqual(await addonRequest({ m: { name: "clock", q: "now" } }, list), { ok: true, text: "now" });
	for (const name of ["bad", "deaf", "nobody", undefined]) assert.equal((await addonRequest({ m: { name } }, list)).ok, false);
	assert.equal(addonServiceAlias("ts", [{ serviceAliases: { ts: "TimeServ" } }]), "TimeServ");
	assert.equal(addonServiceAlias("constructor", [{ serviceAliases: {} }]), null);
});

test("an add-on's data reaches the pages, and goes away with null", async () => {
	const { ircd, net, events } = await setup();
	net.setAddonData("clock", null);
	assert.ok(!events.some((e) => e.t === "addon-data"));
	net.setAddonData("clock", { at: 5 });
	assert.deepEqual(net.summary().addons.clock, { at: 5 });
	net.setAddonData("clock", null);
	assert.ok(!net.summary().addons.clock);
	assert.deepEqual(events.filter((e) => e.t === "addon-data").map((e) => e.data), [{ at: 5 }, null]);
	net.disconnect();
	await ircd.close();
});
