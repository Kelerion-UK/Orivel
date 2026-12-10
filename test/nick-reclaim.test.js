import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { isQuiet, normalizeQuiet } from "../server/quiet.js";

function setup(config = {}) {
	const sent = [];
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-nick-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {}, saveSoon() {}, raw() {}, textLog() {}, hasClients: () => true, notifyHighlight: (n, b, m) => events.push({ t: "notified", text: m.text }),
	};
	const net = new Network(s, { name: "Net", host: "127.0.0.1", nick: "kel", autoconnect: false, ...config });
	net.conn = { caps: { enabled: new Set(), available: new Map() }, registered: true, nick: "kel_", nickAttempt: 1, account: "kel", isupport: new Map([["MONITOR", "100"]]), has: () => false, isChannel: (t) => /^[#&]/.test(t), casefold: (x) => String(x).toLowerCase(), raw: (c, p) => sent.push([c, ...(p || [])]) };
	return { net, sent, events };
}
const line = (command, params, nick = null) => ({ command, params, nick, user: "u", host: "h", prefix: nick || "irc.example", tags: {}, time: new Date() });
const nicks = (sent) => sent.filter((l) => l[0] === "NICK");

test("a nick that was in use is taken back when MONITOR says it's free, quietly if that fails", (t) => {
	const { net, sent, events } = setup();
	t.after(() => net.endReclaim());
	net.startReclaim();
	net.syncMonitor();
	assert.ok(sent.some((l) => l[0] === "MONITOR" && l[1] === "+" && l[2].split(",").includes("kel")));
	net.handleInner(line("731", ["kel_", "kel"]));
	assert.deepEqual(nicks(sent), [["NICK", "kel"]]);
	const before = events.filter((e) => e.t === "msg").length;
	net.handleInner(line("433", ["kel_", "kel", "Nickname is already in use"]));
	assert.equal(events.filter((e) => e.t === "msg").length, before, "no error for our own attempt");
	net.conn.nick = "kel"; // what the connection does on seeing the NICK
	net.handleInner(line("NICK", ["kel"], "kel_"));
	assert.equal(net.wantNick, null);
	assert.ok(sent.some((l) => l[0] === "MONITOR" && l[1] === "-" && l[2] === "kel"));
});

test("no reclaiming unless the nick was refused at connect, or when switched off", (t) => {
	for (const [cfg, attempt] of [[{}, 0], [{ keepNick: false }, 1]]) {
		const { net } = setup(cfg);
		t.after(() => net.endReclaim());
		net.conn.nickAttempt = attempt;
		net.startReclaim();
		assert.ok(!net.wantNick);
	}
});

test("rejoin after a kick: only if asked, and it gives up on the third", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const off = setup();
	off.net.ensureBuffer("#c", "channel");
	off.net.handleInner(line("KICK", ["#c", "kel_", "bye"], "op"));
	t.mock.timers.tick(6000);
	assert.ok(!off.sent.some((l) => l[0] === "JOIN"));

	const on = setup({ rejoinOnKick: true });
	const buf = on.net.ensureBuffer("#c", "channel");
	for (let i = 0; i < 3; i++) {
		buf.joined = true;
		on.net.handleInner(line("KICK", ["#c", "kel_", "bye"], "op"));
		t.mock.timers.tick(6000);
	}
	assert.equal(on.sent.filter((l) => l[0] === "JOIN").length, 2);
});

test("a channel set to notify for every message notifies; muted still wins", () => {
	const { net, events } = setup();
	const buf = net.ensureBuffer("#c", "channel");
	const say = (text) => net.handleInner(line("PRIVMSG", ["#c", text], "bob"));
	say("one");
	net.setBufferFlag(buf, "notifyAll", true);
	say("two");
	net.setBufferFlag(buf, "muted", true);
	say("three");
	assert.deepEqual(events.filter((e) => e.t === "notified").map((e) => e.text), ["two"]);
	assert.equal(net.bufferView(buf).notifyAll, true);
});

test("quiet hours, over midnight and in the user's time zone", () => {
	const q = normalizeQuiet({ on: true, from: "22:00", to: "07:00", tz: "Europe/London" });
	assert.equal(isQuiet(q, new Date("2026-01-10T23:30:00Z")), true);
	assert.equal(isQuiet(q, new Date("2026-01-10T06:59:00Z")), true);
	assert.equal(isQuiet(q, new Date("2026-01-10T07:00:00Z")), false);
	assert.equal(isQuiet(q, new Date("2026-07-10T21:30:00Z")), true, "22:30 in summer time");
	assert.equal(isQuiet({ ...q, on: false }, new Date("2026-01-10T23:30:00Z")), false);
	assert.deepEqual(normalizeQuiet({ on: 1, from: "25:00", tz: "Nowhere/x" }), { on: false, from: "22:00", to: "07:00", tz: "" });
});
