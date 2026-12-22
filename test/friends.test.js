// The friends list kept by a network's services (server/friends.js), against the mock IRC server. The lines are what
// a real services module sends (docs/friends.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { addonRequest } from "../server/addons.js";
import { onRequest, parseLine } from "../server/friends.js";
import { cameOnline } from "../client/src/lib/friendsonline.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
	for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (fn()) return true;
	return false;
}

const SERVICE = [":irc.example 352 Kestrel * services services.example services.example Friends HB* :0 Friends lists: /friends help", ":irc.example 315 Kestrel Friends :End of /WHO list."];

async function setup({ login = true, who = SERVICE } = {}) {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-friends-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		focus() {}, save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	net.connect();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
	await until(() => net.conn.registered);
	const asked = (n = 1) => until(() => ircd.received.filter((m) => m.command === "FRIENDS").length >= n);
	const lookedUp = () => until(() => ircd.received.some((m) => m.command === "WHO" && m.params[0] === "Friends"));
	const say = (t) => ircd.send(`:Friends!services@services.example NOTICE Kestrel :${t}`);
	if (login) {
		ircd.send(":irc.example 900 Kestrel Kestrel!u@h Kestrel :You are now logged in as Kestrel");
		assert.ok(await lookedUp());
		assert.ok(!ircd.received.some((m) => m.command === "FRIENDS")); // not before we know who that is
		who.forEach((l) => ircd.send(l));
		if (who === SERVICE) assert.ok(await asked());
	}
	const shown = () => [...net.buffers.values()].flatMap((b) => s.store.latest?.("alice", net.id, b.key, 50) || []).map((m) => m.text || "");
	return { s, ircd, net, events, say, asked, lookedUp, shown };
}
const LIST = ["APP 1 BEGIN message off 100", "APP 1 FRIENDS bob/on carol/away/Carol_", "APP 1 FRIENDS dan/off", "APP 1 IN eve/1797870000", "APP 1 OUT fred/1797870000", "APP 1 BLOCKED gus", "APP 1 END"];

test("asks once logged in, and passes the whole list to the pages", async () => {
	const { ircd, net, events, say } = await setup();
	assert.deepEqual(ircd.received.find((m) => m.command === "FRIENDS").params, ["APP"]);
	LIST.slice(0, -1).forEach(say);
	await wait();
	assert.equal(net.addonData, undefined); // nothing half-finished
	say(LIST.at(-1));
	assert.ok(await until(() => net.addonData?.friends));
	assert.deepEqual(net.addonData.friends, {
		alerts: "message", hide: false, max: 100,
		friends: [{ name: "bob", state: "on", nick: "bob" }, { name: "carol", state: "away", nick: "Carol_" }, { name: "dan", state: "off", nick: "dan" }],
		in: [{ name: "eve", at: 1797870000000 }], out: [{ name: "fred", at: 1797870000000 }], blocked: ["gus"],
	});
	assert.ok(events.some((e) => e.t === "addon-data" && e.name === "friends" && e.data.friends.length === 3));
	assert.equal(net.summary().addons.friends.friends.length, 3); // a page opened later gets it too
	assert.equal(net.getBuffer("Friends"), undefined); // and no window or line of it
	net.disconnect();
	await ircd.close();
});

test("a network without the service, or with someone else called Friends: /friends is never sent", async () => {
	const end = ":irc.example 315 Kestrel Friends :End of /WHO list.";
	const line = (flags, name) => `:irc.example 352 Kestrel * u host irc.example Friends ${flags} :0 ${name}`;
	for (const who of [[end], [line("H", "Friends lists: hello"), end], [line("H*", "Just an oper"), end], [line("H*", "My Friends lists"), end]]) {
		const { ircd, net, events } = await setup({ who });
		const before = events.length;
		await wait(300);
		assert.ok(!ircd.received.some((m) => m.command === "FRIENDS"), who[0]);
		assert.ok(!net.addonData?.friends);
		assert.ok(!events.slice(before).some((e) => /End of|Friends lists|Just an oper/.test(JSON.stringify(e)))); // nothing of it shown
		assert.equal(net.friendsApp.looks, 1); // it looks again in a while: services may have been away
		net.disconnect();
		await ircd.close();
	}
});

test("a server without /friends: nothing shown, not asked again", async () => {
	const { ircd, net, events } = await setup();
	const before = events.length;
	ircd.send(":irc.example 421 Kestrel FRIENDS :Unknown command");
	await wait();
	assert.ok(!net.addonData?.friends);
	assert.ok(!events.slice(before).some((e) => JSON.stringify(e).includes("Unknown command")));
	assert.equal(net.friendsApp.timer._destroyed ?? true, true);
	// typed by hand, the server's answer is shown as usual
	handleCommand(net, net.buffers.get("*server*"), "/friends list");
	ircd.send(":irc.example 421 Kestrel FRIENDS :Unknown command");
	assert.ok(await until(() => events.slice(before).some((e) => JSON.stringify(e).includes("Unknown command"))));
	net.disconnect();
	await ircd.close();
});

test("not logged in: not asked, and logging out takes it away", async () => {
	const { ircd, net, say, asked, lookedUp } = await setup({ login: false });
	await wait(2300);
	assert.ok(!ircd.received.some((m) => m.command === "FRIENDS"));
	assert.ok(!ircd.received.some((m) => m.command === "WHO" && m.params[0] === "Friends"));
	ircd.send(":irc.example 900 Kestrel Kestrel!u@h Kestrel :You are now logged in as Kestrel");
	assert.ok(await lookedUp());
	SERVICE.forEach((l) => ircd.send(l));
	assert.ok(await asked());
	LIST.forEach(say);
	assert.ok(await until(() => net.addonData?.friends));
	ircd.send(":irc.example 901 Kestrel Kestrel!u@h :You are now logged out");
	assert.ok(await until(() => !net.addonData.friends));
	net.disconnect();
	await ircd.close();
});

test("a change: sent, its answer returned, one at a time", async () => {
	const { ircd, net, s, say } = await setup();
	LIST.forEach(say);
	await until(() => net.addonData?.friends);
	const ask = (cmd, arg) => addonRequest({ net, session: s, m: { t: "addon", name: "friends", cmd, arg } });
	const a = ask("add", "zoe"), b = ask("REMOVE", "bob");
	const sent = () => ircd.received.filter((m) => m.command === "FRIENDS" && m.params.length > 1).map((m) => m.params.join(" "));
	assert.ok(await until(() => sent().length === 1));
	await wait();
	assert.deepEqual(sent(), ["APP ADD zoe"]);
	say("APP 1 RE Request sent to \x02zoe\x02. You'll be friends if they accept.");
	say("APP 1 DONE");
	assert.deepEqual(await a, { ok: true, text: "Request sent to zoe. You'll be friends if they accept." });
	assert.ok(await until(() => sent().length === 2));
	ircd.send(":irc.example 440 Kestrel Friends :Services are currently down. Please try again later.");
	assert.equal((await b).ok, false);
	assert.ok(!net.addonData.friends);
	net.disconnect();
	await ircd.close();
});

test("what a page may ask", async () => {
	const { ircd, net, s, say } = await setup();
	LIST.forEach(say);
	await until(() => net.addonData?.friends);
	const n = ircd.received.length;
	for (const m of [{ cmd: "HELP", arg: "x" }, { cmd: "ADD", arg: "" }, { cmd: "ADD", arg: "a b" }, { cmd: "ADD", arg: "#chan" }, { cmd: "ADD", arg: "a\r\nQUIT" }, { cmd: "ADD", arg: ":x" }, { cmd: "HIDE", arg: "maybe" }, { cmd: "ALERTS", arg: "all" }, { cmd: "constructor", arg: "x" }]) assert.equal((await onRequest({ net, session: s, m })).ok, false, JSON.stringify(m));
	assert.equal((await onRequest({ net, session: { guestAllow: () => false }, m: { cmd: "ADD", arg: "bob" } })).ok, false);
	await wait();
	assert.equal(ircd.received.length, n);
	net.disconnect();
	await ircd.close();
	assert.equal((await onRequest({ net, session: s, m: { cmd: "ADD", arg: "bob" } })).ok, false); // disconnected
});

test("ordinary messages from Friends are shown; /friends is answered where it was typed", async () => {
	const { ircd, net, events, say } = await setup();
	LIST.forEach(say);
	await until(() => net.addonData?.friends);
	ircd.send(":Kestrel!u@h JOIN #kitchen");
	await until(() => net.getBuffer("#kitchen"));
	handleCommand(net, net.getBuffer("#kitchen"), "/friends list");
	say("Your friends (1):");
	assert.ok(await until(() => events.some((e) => e.bufId === net.getBuffer("#kitchen").id && JSON.stringify(e).includes("Your friends (1)"))));
	ircd.send(":Friends!services@services.example PRIVMSG Kestrel :bob is online.");
	assert.ok(await until(() => net.getBuffer("Friends")));
	net.disconnect();
	await ircd.close();
});

test("someone else can't send a list", async () => {
	const { ircd, net } = await setup();
	for (const l of LIST) ircd.send(`:Friendz!x@y NOTICE Kestrel :${l}`);
	await wait();
	assert.ok(!net.addonData?.friends);
	assert.equal(parseLine("FRIENDS bob/on", null), null);
	net.disconnect();
	await ircd.close();
});

test("the pop-up: only for a friend who was offline a moment ago", () => {
	const list = (...f) => ({ friends: f.map(([name, state, nick]) => ({ name, state, nick: nick || name })) });
	const names = (a, b) => cameOnline(a, b).map((f) => f.name);
	assert.deepEqual(names(list(["bob", "off"], ["carol", "on"]), list(["Bob", "on"], ["carol", "off"])), ["Bob"]); // offline isn't announced
	assert.deepEqual(names(list(["bob", "off"]), list(["bob", "away"])), ["bob"]);
	assert.deepEqual(names(list(["bob", "away"]), list(["bob", "on"])), []); // back from away: was there all along
	assert.deepEqual(names(list(["bob", "on"]), list(["bob", "on"])), []); // the same list again
	assert.deepEqual(names(list(), list(["bob", "on"])), []); // a new friend
	assert.deepEqual(names(undefined, list(["bob", "on"])), []); // the first list, or after a reconnect
	assert.deepEqual(names(list(["bob", "off"]), null), []); // logged out
});

test("someone else on the nick Friends can't send a list: not where there's no service, nor beside the real one", async (t) => {
	const evil = (ircd) => LIST.forEach((l) => ircd.send(`:Friends!evil@evil.example NOTICE Kestrel :${l}`));
	// No friends service on this network: an ordinary user takes the nick and sends a list
	const a = await setup({ who: [":irc.example 315 Kestrel Friends :End of /WHO list."] });
	t.after(async () => (a.net.disconnect(), await a.ircd.close()));
	await wait();
	evil(a.ircd);
	await wait(300);
	assert.equal(a.net.addonData?.friends ?? null, null);
	// The real service is there, but the notices come from another user@host
	const b = await setup();
	t.after(async () => (b.net.disconnect(), await b.ircd.close()));
	evil(b.ircd);
	await wait(300);
	assert.equal(b.net.addonData?.friends ?? null, null);
	LIST.forEach(b.say); // the service itself still works
	assert.ok(await until(() => b.net.addonData?.friends?.friends?.length === 3));
});
