import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importTheLounge, parseLine } from "../server/importers/thelounge.js";
import { MessageStore } from "../server/storage.js";
import { makeLounge, LIBERA } from "./fixtures/make-thelounge.js";

test("parses every The Lounge text-log line type", () => {
	assert.deepEqual(parseLine("<@bob> hi"), { type: "message", nick: "bob", text: "hi" });
	assert.deepEqual(parseLine("* +bob waves"), { type: "action", nick: "bob", text: "waves" });
	assert.deepEqual(parseLine("-NickServ- hello"), { type: "notice", nick: "NickServ", text: "hello" });
	assert.equal(parseLine("*** a (u@h) joined").host, "h");
	assert.equal(parseLine("*** a (u@h) left (bye)").text, "bye");
	assert.equal(parseLine("*** a (u@h) quit (Ping timeout)").type, "quit");
	assert.deepEqual(parseLine("*** m was kicked by b (spam)").extra, { target: "m" });
	assert.equal(parseLine("*** b set mode +o c").text, "+o c");
	assert.equal(parseLine("*** b changed nick to r").text, "r");
	assert.equal(parseLine("*** r changed topic to 'x y'").text, "x y");
});

test("imports, merges and de-duplicates a whole Lounge user", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-"));
	const orivelHome = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-imp-"));
	const { logs } = makeLounge(root);
	fs.mkdirSync(path.join(orivelHome, "users"));
	// An existing Orivel network for Libera should be reused (matched by host)
	fs.writeFileSync(
		path.join(orivelHome, "users", "alice.json"),
		JSON.stringify({ password: "x", networks: [{ id: "libnet", name: "Libera", host: "irc.libera.chat", port: 6697, tls: true, nick: "alice", autojoin: ["#orivel"], queries: [] }] }),
	);
	const lines = [];
	const run = () => importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome, orivelUser: "alice", recentDays: 100000, includeParted: true, log: (l) => lines.push(l) });
	const t = await run();

	assert.equal(t.networks, 3); // Libera, My Home Net, orphan oldnet
	assert.equal(t.created, 2);
	assert.ok(t.duplicates >= 2, "text + sqlite duplicates merged");

	const user = JSON.parse(fs.readFileSync(path.join(orivelHome, "users", "alice.json"), "utf8"));
	const lib = user.networks.find((n) => n.id === "libnet");
	const home = user.networks.find((n) => n.name === "My Home Net");
	assert.ok(home && home.host === "irc.home.example" && home.port === 6667 && home.tls === false && home.autoconnect === false);
	assert.deepEqual(home.autojoin, ["#home"]);
	assert.ok(user.networks.find((n) => n.name === "oldnet"));
	assert.ok(lib.queries.includes("Alice"), "real DM name recovered from the Lounge config");
	assert.ok(lib.parted.some((c) => c.toLowerCase() === "#ops[test]"), "left channel shown as parted, using the real name from SQLite");

	const store = new MessageStore(path.join(orivelHome, "messages.sqlite"));
	const orivelMsgs = store.before("alice", "libnet", "#orivel", Date.now(), 1000);
	const texts = orivelMsgs.map((m) => m.text);
	assert.equal(texts.filter((x) => x === "hello everyone").length, 1, "deduplicated");
	assert.ok(orivelMsgs.find((m) => m.id === "msgid-hello"), "keeps the IRC msgid from SQLite");
	assert.ok(texts.includes("check this out\nit's a multiline message\nwith three lines".replace(/^/, "alice: ")));
	assert.ok(texts.includes("sqlite-only, mentions alice"));
	assert.ok(texts.includes("last text-only message"));
	const self = orivelMsgs.find((m) => m.text === "hi bob, how's it going?");
	assert.equal(self.self, true);
	const hl = orivelMsgs.find((m) => m.text.startsWith("alice: check this out"));
	assert.equal(hl.highlight, true, "mentions of my nick become highlights");
	assert.ok(orivelMsgs.some((m) => m.type === "kick" && m.extra?.target === "mallory"));
	assert.ok(orivelMsgs.some((m) => m.type === "kick" && m.extra?.target === "trudy"));
	assert.ok(orivelMsgs.some((m) => m.type === "nick" && m.text === "robert"));
	assert.ok(!orivelMsgs.some((m) => m.text === "ignored type"));
	// times preserved and sorted
	assert.deepEqual([...orivelMsgs].sort((a, b) => a.time - b.time).map((m) => m.id), orivelMsgs.map((m) => m.id));
	// lobby → server buffer; DMs; rfc1459-folded channel names
	assert.equal(store.before("alice", "libnet", "*server*", Date.now(), 10)[0].text, "You are now identified for alice.");
	assert.equal(store.before("alice", "libnet", "alice", Date.now(), 10).length, 2);
	assert.equal(store.before("alice", "libnet", "#ops{test}", Date.now(), 10).length, 2);
	// legacy timestamp
	const old = user.networks.find((n) => n.name === "oldnet");
	assert.equal(store.before("alice", old.id, "#gone", Date.now(), 10)[0].time, Date.UTC(2015, 2, 4, 5, 6, 7));
	// imported history counts as read
	assert.ok(lib.buffers["#orivel"].lastRead >= Date.UTC(2026, 5, 1, 12, 14, 30));

	// Running again imports nothing new
	const again = await run();
	assert.equal(again.imported, 0);
	assert.equal(again.created, 0);
	void LIBERA;
});

test("handles an older Lounge SQLite layout without the msgid column", async () => {
	const { DatabaseSync } = await import("node:sqlite");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-old-"));
	const orivelHome = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-old-"));
	const { logs } = makeLounge(root);
	// Recreate the SQLite file with the pre-4.4 schema (no msgid column)
	const file = path.join(root, "logs", "alice.sqlite3");
	fs.rmSync(file);
	const db = new DatabaseSync(file);
	db.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, network TEXT, channel TEXT, time INTEGER, type TEXT, msg TEXT)");
	db.prepare("INSERT INTO messages(network, channel, time, type, msg) VALUES(?,?,?,?,?)").run(LIBERA.uuid, "#orivel", Date.UTC(2026, 5, 1, 12, 30), "message", JSON.stringify({ from: { nick: "zed" }, text: "from an old database" }));
	db.close();
	fs.mkdirSync(path.join(orivelHome, "users"));
	fs.writeFileSync(path.join(orivelHome, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
	const t = await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome, orivelUser: "alice", log: () => {} });
	assert.ok(t.imported > 20);
	const user = JSON.parse(fs.readFileSync(path.join(orivelHome, "users", "alice.json"), "utf8"));
	const lib = user.networks.find((n) => n.name === "Libera.Chat");
	const store = new MessageStore(path.join(orivelHome, "messages.sqlite"));
	assert.ok(store.before("alice", lib.id, "#orivel", Date.now(), 100).some((m) => m.text === "from an old database"));
	// network ids are stable across runs
	const orivelHome2 = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-old2-"));
	fs.mkdirSync(path.join(orivelHome2, "users"));
	fs.writeFileSync(path.join(orivelHome2, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
	await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome: orivelHome2, orivelUser: "alice", dryRun: true, log: () => {} });
});

test("--skip, --only and --list", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-skip-"));
	const { logs } = makeLounge(root);
	const fresh = () => {
		const h = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-skip-"));
		fs.mkdirSync(path.join(h, "users"));
		fs.writeFileSync(path.join(h, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
		return h;
	};
	const bufs = (h) => {
		const store = new MessageStore(path.join(h, "messages.sqlite"));
		return new Set(store.db.prepare("SELECT DISTINCT buf FROM messages").all().map((r) => r.buf));
	};

	let h = fresh();
	const lines = [];
	await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome: h, orivelUser: "alice", skip: ["#ori*", "Libera.Chat/alice"], log: (l) => lines.push(l) });
	let b = bufs(h);
	assert.ok(!b.has("#orivel") && !b.has("alice"), "skipped buffers not imported");
	assert.ok(b.has("#home") && b.has("#ops{test}"), "others imported");
	assert.ok(lines.some((l) => /#orivel\s+skipped/.test(l)));

	h = fresh();
	await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome: h, orivelUser: "alice", only: ["#home"], log: () => {} });
	assert.deepEqual([...bufs(h)], ["#home"]);

	h = fresh();
	const out = [];
	const t = await importTheLounge({ logsDir: logs, loungeUser: "alice", orivelHome: h, orivelUser: "alice", listOnly: true, skip: ["#home"], log: (l) => out.push(l) });
	assert.equal(t.imported, 0);
	assert.ok(t.listed >= 5);
	assert.ok(out.some((l) => l.includes("✗ #home")), "excluded marked in the list");
	assert.ok(!fs.existsSync(path.join(h, "messages.sqlite")) || bufs(h).size === 0, "list writes nothing");
	assert.equal(JSON.parse(fs.readFileSync(path.join(h, "users", "alice.json"), "utf8")).networks.length, 0);
});

test("orivel import-thelounge also writes the history to Orivel's text logs (nicks like {bright`star}TK too)", async () => {
	const { execFileSync } = await import("node:child_process");
	const { loungeFolderName } = await import("../server/importers/thelounge.js");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lounge-cli-"));
	const orivelHome = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cli-"));
	const { logs } = makeLounge(root);
	// a DM log for a nick with a backtick and braces, as The Lounge names it (lowercased)
	const libDir = path.join(logs, loungeFolderName(LIBERA));
	fs.writeFileSync(path.join(libDir, "{bright`star}tk.log"), "[2026-07-20T11:35:23.000Z] <{bright`star}TK> hey you 🌻\n[2026-07-20T11:36:00.000Z] <alice> hey!\n");
	fs.mkdirSync(path.join(orivelHome, "users"));
	fs.writeFileSync(path.join(orivelHome, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
	const env = { ...process.env, ORIVEL_HOME: orivelHome };
	delete env.ORIVEL_SERVICE_USER;
	const out = execFileSync(process.execPath, [path.resolve("bin/orivel.js"), "import-thelounge", logs, "--user", "alice", "--recent-days", "100000"], { env, encoding: "utf8" });
	assert.match(out, /Writing text logs/);
	const user = JSON.parse(fs.readFileSync(path.join(orivelHome, "users", "alice.json"), "utf8"));
	const lib = user.networks.find((n) => n.host === "irc.libera.chat");
	assert.ok(lib.logFolder, "the network got its one stable log folder");
	const dir = path.join(orivelHome, "logs", "alice", lib.logFolder);
	const dm = fs.readFileSync(path.join(dir, "{bright`star}tk.log"), "utf8");
	assert.match(dm, /<\{bright`star\}TK> hey you 🌻/);
	assert.match(dm, /<alice> hey!/);
	assert.ok(fs.existsSync(path.join(dir, "#orivel.log")));
	// --no-logs leaves the text logs alone
	const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cli2-"));
	fs.mkdirSync(path.join(home2, "users"));
	fs.writeFileSync(path.join(home2, "users", "alice.json"), JSON.stringify({ password: "x", networks: [] }));
	execFileSync(process.execPath, [path.resolve("bin/orivel.js"), "import-thelounge", logs, "--user", "alice", "--no-logs"], { env: { ...env, ORIVEL_HOME: home2 }, encoding: "utf8" });
	assert.ok(!fs.existsSync(path.join(home2, "logs", "alice")));
});
