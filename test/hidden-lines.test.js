import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { compileHider } from "../server/highlight.js";

test("compileHider: phrase, wildcard, colour codes, network and channel scope", () => {
	const hide = compileHider([
		{ pattern: "this particular sentence", match: "anywhere" },
		{ pattern: "spam*", match: "word", channels: "#a" },
		{ pattern: "off", match: "word", enabled: false },
	]);
	assert.equal(hide("well THIS particular sentence is here"), true);
	assert.equal(hide("this \x0304particular\x03 sentence"), true, "formatting codes don't hide it");
	assert.equal(hide("spammer", { channel: "#a" }), true);
	assert.equal(hide("spammer", { channel: "#b" }), false);
	assert.equal(hide("off"), false, "disabled rule");
	assert.equal(hide("nothing here"), false);
});

function setup(rules) {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hl-")), "m.sqlite")),
		settings: { hideRules: rules },
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {}, events,
	};
	const net = new Network(s, { name: "Net", host: "127.0.0.1", nick: "alice", autoconnect: false });
	net.conn = { registered: true, isupport: new Map(), has: () => false, isChannel: (t) => /^[#&]/.test(t), raw() {} };
	return { s, net };
}
const priv = (nick, target, text) => ({ command: "PRIVMSG", params: [target, text], nick, user: "u", host: "h", prefix: nick, tags: {}, time: new Date() });

test("a hidden line is dropped: not stored, no unread, no DM window; others and your own lines stay", () => {
	const { s, net } = setup([{ pattern: "this particular sentence", match: "anywhere" }]);
	net.handleInner(priv("bob", "#chan", "hello"));
	net.handleInner(priv("bob", "#chan", "Please ignore THIS particular sentence ok"));
	net.handleInner(priv("carol", "alice", "this particular sentence"));
	net.handleInner(priv("alice", "#chan", "I may say this particular sentence myself"));
	const chan = net.getBuffer("#chan");
	const shown = s.events.filter((e) => e.t === "msg").map((e) => e.msg.text);
	assert.deepEqual(shown, ["hello", "I may say this particular sentence myself"]);
	assert.equal(chan.unread, 1);
	assert.equal(net.getBuffer("carol"), undefined, "no empty DM window for a hidden line");
});
