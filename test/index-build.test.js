// Search indexes on a big history are built by another process while the server carries on. Only one process can
// write to the history at a time, so messages that arrive meanwhile wait beside it, and are seen everywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { MessageStore } from "../server/storage.js";
import { HistoryCrypto, loadServerKey } from "../server/history-crypto.js";

const ALL = ["messages_mentions", "messages_linked", "messages_nick", "messages_window"];
const T = 1_700_000_000_000;
const msg = (i, more = {}) => ({ id: "m" + i, time: T + i * 1000, type: "message", nick: "nick" + (i % 5), text: `line ${i}`, ...more });
const dirs = [];
process.on("exit", () => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => (dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-index-"))), dirs.at(-1));

// Takes the database as the real builder does, and keeps it until the file "go" is there
const SLOW = `const { DatabaseSync } = require("node:sqlite"); const fs = require("node:fs"); const path = require("node:path");
const [file, sql] = process.argv.slice(1); const at = (f) => path.join(path.dirname(file), f);
const db = new DatabaseSync(file); db.exec("BEGIN IMMEDIATE"); fs.writeFileSync(at("locked"), "");
const t = setInterval(() => { if (!fs.existsSync(at("go"))) return; clearInterval(t); db.exec(sql); db.exec("COMMIT"); db.close(); }, 20);`;

function make({ n = 300, slow = true, dir = tmp(), crypto = null } = {}) {
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	if (crypto) s.setCrypto(crypto);
	s.bigRows = 10;
	for (let i = 1; i <= n; i++) s.insert("u", "n", "#c", msg(i));
	if (slow) s.builderArgs = () => ["--disable-warning=ExperimentalWarning", "-e", SLOW, "--"];
	return Object.assign(s, { dir });
}
const until = async (what, ok, ms = 20_000) => {
	for (const stop = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > stop) assert.fail("timed out: " + what);
};
async function building(s) {
	fs.rmSync(path.join(s.dir, "locked"), { force: true });
	s.indexNext();
	assert.ok(s.building && s.held, "building");
	await until("the builder has the database", () => fs.existsSync(path.join(s.dir, "locked")));
}
const ids = (rows) => rows.map((r) => (r.msg || r).id);
const heldGone = (s) => !fs.readdirSync(s.dir).some((f) => f.includes("-held"));
function done(s) {
	s.stopIndexes();
	s.db.close();
}

test("the real builder makes every index, one after the other, and the messages that came meanwhile are kept", async () => {
	const s = make({ n: 3000, slow: false });
	const soon = s.indexSoon;
	s.indexSoon = (ms) => soon.call(s, Math.min(ms, 5));
	s.startIndexes();
	assert.deepEqual(s.missingIndexes(), ALL, "not on the spot: this is a big history");
	let i = 3000;
	await until("all built", () => (s.insert("u", "n", "#c", msg(++i)), !s.missingIndexes().length && !s.building), 60_000);
	assert.equal(s.held, null);
	assert.ok(heldGone(s));
	assert.deepEqual(ids(s.after("u", "n", "#c", 0, 1e6)), Array.from({ length: i }, (_, k) => "m" + (k + 1)));
	assert.equal(s.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
	done(s);
});

test("while an index is built, messages are taken without waiting and seen everywhere, then put in the history", async () => {
	const s = make();
	await building(s);
	const t = Date.now();
	assert.equal(s.insert("u", "n", "#c", msg(301, { text: "fresh https://example.com", highlight: true })), true);
	assert.equal(s.insert("u", "n", "#c", msg(301)), false, "the same one again");
	assert.equal(s.insert("u", "n", "#c", msg(5)), false, "one the history has");
	assert.equal(s.insert("u", "n", "newpm", { ...msg(302), self: true }), true);
	assert.ok(Date.now() - t < 1000, "didn't wait for the builder");
	assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, 300, "the history itself isn't touched");
	const look = async (when) => {
		assert.deepEqual(ids(s.before("u", "n", "#c", T * 2, 3)), ["m299", "m300", "m301"], when);
		assert.deepEqual(ids(s.after("u", "n", "#c", T + 299_000, 3)), ["m299", "m300", "m301"], when);
		assert.deepEqual(ids(s.after("u", "n", "#c", T + 299_000, 2)), ["m299", "m300"], when);
		assert.deepEqual(ids(s.from("u", "n", "#c", T + 300_000)), ["m300", "m301"], when);
		assert.equal(s.newestTime("u", "n", "#c"), T + 301_000);
		assert.equal(s.latestTime("u", "n", "#c"), T + 301_000);
		assert.equal(s.oldestTime("u", "n", "#c"), T + 1000);
		assert.equal(s.oldestTime("u", "n", "newpm"), T + 302_000);
		assert.deepEqual(s.unreadSince("u", "n", "#c", T + 299_000), { unread: 2, highlights: 1 });
		assert.ok(s.wroteIn("u", "n", "newpm"));
		assert.deepEqual(s.bufferKeys("u", "n").sort(), ["#c", "newpm"]);
		assert.equal(s.get("u", "n", "m301").buf, "#c");
		assert.deepEqual(ids(await s.mentions("u")), ["m301"], when);
		assert.deepEqual(ids(await s.withLinks("u", {})), ["m301"], when);
		assert.deepEqual(ids(await s.withLinks("u", { net: "n", buf: "#c" })), ["m301"], when);
		assert.deepEqual(ids(await s.search("u", { query: "fresh" })), ["m301"], when);
		assert.deepEqual(ids(await s.search("u", { query: "line", net: "n", buf: "#c", limit: 2 })).slice(0, 2), ["m300", "m299"], when);
		assert.deepEqual(ids(await s.search("u", { query: "from:nick1", net: "n", buf: "#c", limit: 300 })).slice(0, 2), ["m301", "m296"], when);
	};
	await look("held");
	assert.ok(s.building, "reading didn't stop the build");
	// A reaction to, or edit of, a message that is waiting doesn't stop it either
	assert.equal(s.mutate("u", "n", "m301", (m) => ({ ...m, reactions: { x: ["a"] } })).msg.reactions.x[0], "a");
	assert.ok(s.building);
	fs.writeFileSync(path.join(s.dir, "go"), "");
	await until("built", () => !s.building);
	assert.ok(s.hasIndex(ALL[0]) && heldGone(s) && !s.held);
	assert.deepEqual(s.get("u", "n", "m301").msg.reactions, { x: ["a"] });
	await look("put back");
	done(s);
});

test("anything that changes older history stops the build at once, loses nothing, and the build is tried again", async () => {
	const s = make();
	const changes = {
		mutate: () => assert.equal(s.mutate("u", "n", "m7", (m) => ({ ...m, text: "edited" })).msg.text, "edited"),
		hide: () => assert.deepEqual(s.hide("u", "n", "#c", ["m8", "w"]), ["m8", "w"]),
		rename: () => s.renameBuffer("u", "n", "w", "w2"),
		deleteBuffer: () => s.deleteBuffer("u", "n", "w"),
		deleteNetwork: () => s.deleteNetwork("u", "other"),
		deleteUser: () => s.deleteUser("someone"),
		noteTodo: () => s.noteTodo("u", 5),
		clearTodo: () => s.clearTodo("u"),
		markEncrypted: () => s.markEncrypted(),
		clearEncryptedMark: () => s.clearEncryptedMark(),
		compact: () => s.compact(),
	};
	let i = 1000;
	for (const [name, change] of Object.entries(changes)) {
		await building(s);
		s.insert("u", "n", name === "hide" ? "#c" : "w", { ...msg(++i), id: name === "hide" ? "w" : "m" + i });
		const t = Date.now();
		change();
		assert.ok(Date.now() - t < 3000, `${name} waited ${Date.now() - t} ms`);
		assert.ok(!s.building && !s.held && heldGone(s), name);
		const rows = s.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE mid = ?").get(name === "hide" ? "w" : "m" + i).n;
		assert.equal(rows, name === "deleteBuffer" ? 0 : 1, name);
		assert.ok(s.indexTimer, name);
	}
	await building(s);
	await s.prune(1);
	assert.ok(!s.building);
	assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, 0);
	assert.equal(s.indexTries, 12, "waits longer after each");
	done(s);
});

test("a builder that fails: the messages are put back and it's tried again", async () => {
	const s = make();
	s.builderArgs = () => ["-e", "console.error('no room'); process.exit(3)", "--"];
	s.indexNext();
	s.insert("u", "n", "#c", msg(301));
	await until("failed", () => !s.building);
	assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, 301);
	assert.equal(s.indexTries, 1);
	assert.ok(heldGone(s));
	done(s);
});

test("too little disk space: no build", () => {
	const s = make();
	const real = fs.statfsSync;
	fs.statfsSync = () => ({ bavail: 1, bsize: 4096 });
	try {
		s.indexNext();
	} finally {
		fs.statfsSync = real;
	}
	assert.ok(!s.building && !s.held);
	done(s);
});

test("a server killed during a build: the waiting messages are there at the next start", async () => {
	const dir = tmp();
	make({ dir }).db.close();
	const code = `import { MessageStore } from ${JSON.stringify(new URL("../server/storage.js", import.meta.url).href)};
		const s = new MessageStore(${JSON.stringify(path.join(dir, "messages.sqlite"))});
		s.builderArgs = () => ["-e", "setTimeout(() => {}, 1500)", "--"];
		s.indexNext();
		s.insert("u", "n", "#c", { id: "late", time: ${T * 1.1}, type: "message", nick: "a", text: "late one" });
		process.kill(process.pid, "SIGKILL");`;
	await new Promise((r) => spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: "ignore" }).on("exit", r));
	assert.ok(fs.existsSync(path.join(dir, "messages-held.sqlite")));
	const s = Object.assign(new MessageStore(path.join(dir, "messages.sqlite")), { dir });
	assert.equal(s.get("u", "n", "late"), null, "only the server itself puts them back");
	s.startIndexes();
	assert.equal(s.get("u", "n", "late").msg.text, "late one");
	assert.ok(heldGone(s) && !s.missingIndexes().length);
	done(s);
});

test("stopping the server and a hot update both put the messages back first", async () => {
	for (const how of ["stopIndexes", "hotUpgrade"]) {
		const s = make();
		await building(s);
		s.insert("u", "n", "#c", msg(301));
		s[how]();
		assert.ok(!s.building && !s.held && heldGone(s), how);
		assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, 301, how);
		done(s);
	}
});

test("encrypted history: what waits is encrypted too, and readable before and after", async () => {
	const dir = tmp();
	const crypto = new HistoryCrypto({ mode: "server", serverKey: loadServerKey(path.join(dir, "history.key"), { create: true }) });
	const s = make({ dir, crypto });
	await building(s);
	s.insert("u", "n", "#c", msg(301, { text: "secretword" }));
	const files = () => fs.readdirSync(dir).filter((f) => f.startsWith("messages")).map((f) => fs.readFileSync(path.join(dir, f)));
	assert.ok(!files().some((b) => b.includes("secretword")));
	assert.deepEqual(ids(await s.search("u", { query: "secretword" })), ["m301"]);
	fs.writeFileSync(path.join(dir, "go"), "");
	await until("built", () => !s.building);
	assert.deepEqual(ids(await s.search("u", { query: "secretword" })), ["m301"]);
	assert.ok(!files().some((b) => b.includes("secretword")));
	done(s);
});
