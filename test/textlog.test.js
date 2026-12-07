import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TextLogWriter, formatLine, assignFolder, fileNameFor } from "../server/textlog.js";
import { parseLine } from "../server/importers/thelounge.js";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { exportLogs } from "../server/export.js";
import { MockIrcd } from "./mock-ircd.js";

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const noPrivs = { asReader: (fn) => fn(), start() {} };

test("text log lines use The Lounge's format (and re-import cleanly)", () => {
	const t = Date.UTC(2026, 0, 2, 3, 4, 5);
	const cases = [
		{ type: "message", nick: "bob", text: "hello" },
		{ type: "action", nick: "bob", text: "waves" },
		{ type: "notice", nick: "NickServ", text: "hi" },
		{ type: "join", nick: "bob", user: "b", host: "h" },
		{ type: "part", nick: "bob", user: "b", host: "h", text: "bye" },
		{ type: "quit", nick: "bob", user: "b", host: "h", text: "gone" },
		{ type: "kick", nick: "op", text: "spam", extra: { target: "bob" } },
		{ type: "nick", nick: "bob", text: "robert" },
		{ type: "topic", nick: "op", text: "new topic" },
		{ type: "mode", nick: "op", text: "+o bob" },
	];
	for (const c of cases) {
		const line = formatLine({ ...c, time: t });
		assert.ok(line.startsWith("[2026-01-02T03:04:05.000Z] "), line);
		const parsed = parseLine(line.slice(27).trimEnd());
		assert.equal(parsed.type, c.type, line);
	}
	assert.equal(formatLine({ type: "message", nick: "a", text: "one\ntwo", time: t }), "[2026-01-02T03:04:05.000Z] <a> one\n[2026-01-02T03:04:05.000Z] | two\n");
	assert.equal(fileNameFor("*server*"), "(server).log");
	assert.equal(fileNameFor("#Chan[x]"), "#chan{x}.log");
});

test("folders are chosen once and stay fixed; names are unique per user", () => {
	const a = { config: { name: "Libera Chat" } };
	const b = { config: { name: "Libera Chat" } };
	assert.equal(assignFolder(a, [a, b]), "Libera-Chat");
	assert.equal(assignFolder(b, [a, b]), "Libera-Chat-2");
	a.config.name = "Renamed";
	assert.equal(assignFolder(a, [a, b]), "Libera-Chat", "renaming the network keeps its folder");
});

test("live text logging: one folder per network, survives network and channel renames", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-tl-"));
	const writer = new TextLogWriter(path.join(home, "logs"));
	const nets = [];
	const session = {
		username: "alice",
		store: new MessageStore(path.join(home, "m.sqlite")),
		settings: { highlightWords: [] },
		server: { avatarUrl: (u) => u, webircFor: () => null, textlog: writer },
		broadcast() {},
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		textLog(net, bufKey, msg) {
			writer.write(this.username, assignFolder(net, nets), bufKey, msg);
		},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(session, { name: "Test Net", host: "127.0.0.1", port, tls: false, nick: "me", autojoin: ["#a"] });
	nets.push(net);
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "JOIN");
		ircd.send(`:me!me@h JOIN #a`);
		ircd.send(`@msgid=1 :bob!b@h PRIVMSG #a :first line`);
		await tick();
		const dir = path.join(home, "logs", "alice", "Test-Net");
		assert.ok(fs.existsSync(path.join(dir, "#a.log")));
		assert.ok(fs.existsSync(path.join(dir, "(server).log")), "server messages have their own file");

		// Rename the network: still the same folder
		net.updateConfig({ name: "Something Else" });
		ircd.send(`@msgid=2 :bob!b@h PRIVMSG #a :after network rename`);
		await tick();
		assert.deepEqual(fs.readdirSync(path.join(home, "logs", "alice")), ["Test-Net"]);

		// Channel rename (draft/channel-rename): the file moves with it
		ircd.send(`:mock.server RENAME #a #b :moving`);
		ircd.send(`@msgid=3 :bob!b@h PRIVMSG #b :after channel rename`);
		await tick();
		writer.closeAll();
		await tick();
		assert.ok(!fs.existsSync(path.join(dir, "#a.log")));
		const text = fs.readFileSync(path.join(dir, "#b.log"), "utf8");
		assert.match(text, /<bob> first line/);
		assert.match(text, /<bob> after network rename/);
		assert.match(text, /<bob> after channel rename/);
		assert.equal(net.config.logFolder, "Test-Net");
	} finally {
		net.disconnect();
		writer.stop();
		await ircd.close();
	}
});

test("export writes complete logs from the database", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-exp-"));
	fs.mkdirSync(path.join(home, "users"));
	fs.writeFileSync(path.join(home, "users", "alice.json"), JSON.stringify({ networks: [{ id: "n1", name: "My Net" }, { id: "n2", name: "Other", logFolder: "kept-folder" }] }));
	const store = new MessageStore(path.join(home, "messages.sqlite"));
	const add = (net, buf, i, text) => store.insert("alice", net, buf, { id: `${net}-${buf}-${i}`, time: Date.UTC(2024, 0, 1 + i), type: "message", nick: "bob", text });
	for (let i = 0; i < 5; i++) add("n1", "#chat", i, "msg " + i);
	add("n1", "*server*", 0, "server notice");
	add("n2", "alice", 3, "dm");
	add("n2", "#huge", 3, "big");
	store.db.close();
	const out = path.join(home, "export");
	let t = exportLogs({ home, user: "alice", out, skip: ["#huge"], since: "2024-01-02", privs: noPrivs, log: () => {} });
	assert.equal(fs.readFileSync(path.join(out, "My-Net", "#chat.log"), "utf8").trim().split("\n").length, 4, "--since applied");
	assert.ok(fs.existsSync(path.join(out, "kept-folder", "alice.log")), "uses the network's saved folder");
	assert.ok(!fs.existsSync(path.join(out, "kept-folder", "#huge.log")), "--skip applied");
	// the folder chosen for n1 is saved so live logging uses the same one
	assert.equal(JSON.parse(fs.readFileSync(path.join(home, "users", "alice.json"), "utf8")).networks[0].logFolder, "My-Net");
	// --into-logs uses Orivel's layout (logs/<user>/<folder>)
	t = exportLogs({ home, user: "alice", out: path.join(home, "logs"), intoLogs: true, privs: noPrivs, log: () => {} });
	assert.ok(fs.existsSync(path.join(home, "logs", "alice", "My-Net", "(server).log")));
	assert.equal(t.messages, 8);
	// JSON lines
	exportLogs({ home, user: "alice", out: path.join(home, "j"), format: "jsonl", privs: noPrivs, log: () => {} });
	const first = JSON.parse(fs.readFileSync(path.join(home, "j", "My-Net", "#chat.jsonl"), "utf8").split("\n")[0]);
	assert.equal(first.text, "msg 0");
});

test("rebuilding Orivel's text logs merges with what's there (nothing lost, nothing doubled)", async () => {
	const { readLogEntries, mergeEntries } = await import("../server/export.js");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-merge-"));
	fs.mkdirSync(path.join(home, "users"));
	fs.writeFileSync(path.join(home, "users", "alice.json"), JSON.stringify({ networks: [{ id: "n1", name: "Example Chat", logFolder: "irc.example.net" }] }));
	const store = new MessageStore(path.join(home, "messages.sqlite"));
	const NICK = "{bright`star}tk";
	const at = (d) => Date.UTC(2026, 6, d, 12);
	// imported history (older) + one live message that's also in the file already
	store.insert("alice", "n1", NICK, { id: "a", time: at(20), type: "message", nick: "{bright`star}TK", text: "hello from July 🌻" });
	store.insert("alice", "n1", NICK, { id: "b", time: at(21), type: "message", nick: "Kestrel", self: true, text: "hi back" });
	store.insert("alice", "n1", NICK, { id: "c", time: at(25), type: "message", nick: "{bright`star}TK", text: "live one" });
	store.db.close();
	const dir = path.join(home, "logs", "alice", "irc.example.net");
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, fileNameFor(NICK));
	assert.equal(path.basename(file), "{bright`star}tk.log", "backticks and braces are kept in the file name");
	// what Orivel had already written live: the live message, plus one deleted "for me" since (only in the file)
	const live = formatLine({ time: at(25), type: "message", nick: "{bright`star}TK", text: "live one" });
	const onlyInFile = formatLine({ time: at(22), type: "message", nick: "{bright`star}TK", text: "deleted for me later" });
	fs.writeFileSync(file, onlyInFile + live);

	const t = exportLogs({ home, user: "alice", out: path.join(home, "logs"), intoLogs: true, privs: noPrivs, log: () => {} });
	const lines = fs.readFileSync(file, "utf8").trim().split("\n");
	assert.equal(lines.length, 4, "3 from the database + 1 only in the file, the shared one once");
	assert.match(lines[0], /hello from July 🌻/);
	assert.match(lines[1], /hi back/);
	assert.match(lines[2], /deleted for me later/);
	assert.match(lines[3], /live one/);
	assert.equal(t.files, 1);
	// Running it again changes nothing
	exportLogs({ home, user: "alice", out: path.join(home, "logs"), intoLogs: true, privs: noPrivs, log: () => {} });
	assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 4);

	// Multi-line entries stay together; streams merge by time
	const f2 = path.join(home, "multi.log");
	fs.writeFileSync(f2, "[2026-01-01T00:00:00.000Z] <a> one\ncontinued\n[2026-01-03T00:00:00.000Z] <a> three\n");
	const out = [];
	mergeEntries(readLogEntries(f2), ["[2026-01-02T00:00:00.000Z] <b> two\n", "[2026-01-03T00:00:00.000Z] <a> three\n"][Symbol.iterator](), (x) => out.push(x));
	assert.deepEqual(out, ["[2026-01-01T00:00:00.000Z] <a> one\ncontinued\n", "[2026-01-02T00:00:00.000Z] <b> two\n", "[2026-01-03T00:00:00.000Z] <a> three\n"]);
});

test("orivel merge-logs folds an old folder into the network's folder", async () => {
	const { execFileSync } = await import("node:child_process");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-mlog-"));
	fs.mkdirSync(path.join(home, "users"));
	fs.writeFileSync(path.join(home, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
	const old = path.join(home, "logs", "alice", "irc.example.net");
	const into = path.join(home, "logs", "alice", "Example-Chat");
	fs.mkdirSync(old, { recursive: true });
	fs.mkdirSync(into, { recursive: true });
	const L = (d, who, t) => `[2026-07-${d}T12:00:00.000Z] <${who}> ${t}\n`;
	fs.writeFileSync(path.join(into, "{bright`star}tk.log"), L(20, "x", "imported 1") + L(22, "x", "shared") + L(24, "x", "imported 3"));
	fs.writeFileSync(path.join(old, "{bright`star}tk.log"), L(21, "x", "live 1 ✨") + L(22, "x", "shared") + L(25, "x", "live 2"));
	fs.writeFileSync(path.join(old, "{beauty}grndl.log"), L(26, "b", "only in old"));
	const env = { ...process.env, ORIVEL_HOME: home };
	delete env.ORIVEL_SERVICE_USER;
	const run = (...a) => execFileSync(process.execPath, [path.resolve("bin/orivel.js"), "merge-logs", ...a], { env, encoding: "utf8" });

	run("irc.example.net", "Example-Chat", "--dry-run");
	assert.ok(fs.existsSync(path.join(old, "{beauty}grndl.log")), "dry run changes nothing");

	const out = run("irc.example.net", "Example-Chat");
	assert.match(out, /1 conversation\(s\) merged/);
	assert.match(out, /1 moved/);
	const merged = fs.readFileSync(path.join(into, "{bright`star}tk.log"), "utf8").trim().split("\n");
	assert.deepEqual(
		merged.map((l) => l.replace(/^\[[^\]]+\] <x> /, "")),
		["imported 1", "live 1 ✨", "shared", "imported 3", "live 2"],
		"time order, shared line once",
	);
	assert.match(fs.readFileSync(path.join(into, "{beauty}grndl.log"), "utf8"), /only in old/);
	assert.ok(!fs.existsSync(old), "old folder removed once empty");
	assert.throws(() => run("nope", "Example-Chat"), /No such log folder/);
});

test("text logs keep every line with more conversations than open files", async () => {
	const fsm = await import("node:fs");
	const osm = await import("node:os");
	const pathm = await import("node:path");
	const { TextLogWriter } = await import("../server/textlog.js");
	const dir = fsm.mkdtempSync(pathm.join(osm.tmpdir(), "orivel-tl-many-"));
	const w = new TextLogWriter(dir);
	const errors = [];
	const orig = console.error;
	console.error = (...a) => errors.push(a.join(" "));
	try {
		for (let round = 0; round < 3; round++)
			for (let i = 0; i < 150; i++) w.write("u", "Net", `#c${i}`, { type: "message", time: Date.now(), nick: "n", text: `r${round} line ${i}` });
		w.stop();
		await new Promise((r) => setTimeout(r, 300));
	} finally {
		console.error = orig;
	}
	assert.deepEqual(errors, []);
	for (const i of [0, 77, 149]) {
		const lines = fsm.readFileSync(pathm.join(dir, "u", "Net", `#c${i}.log`), "utf8").trim().split("\n");
		assert.equal(lines.length, 3, `#c${i}: ${lines.length} lines`);
	}
});
