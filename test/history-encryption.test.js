// Encrypted history (config "history.encrypt"): what's on disk, what can be read when, and the conversions.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MessageStore } from "../server/storage.js";
import * as HX from "../server/history-crypto.js";

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hx-"));
const MARK = "zebrafish-" + Math.random().toString(36).slice(2);
const msg = (id, text, extra = {}) => ({ id, time: 1_700_000_000_000 + Number(String(id).replace(/\D/g, "") || 0), type: "message", nick: "alice", text, ...extra });
/** Does the marker appear anywhere in the database files (main, WAL)? */
const onDisk = (dir, what = MARK) =>
	fs.readdirSync(dir).filter((f) => f.startsWith("messages.sqlite")).some((f) => fs.readFileSync(path.join(dir, f)).includes(Buffer.from(what)));
function serverCrypto(dir, mode = "server") {
	return new HX.HistoryCrypto({ mode, serverKey: HX.loadServerKey(path.join(dir, "history.key"), { create: true }) });
}
const convertAll = (store) => {
	let n = 0;
	for (let after = 0, r; ; after = r.next) {
		r = store.convertSlice(after, 500);
		n += r.changed;
		if (r.done) break;
	}
	store.compact();
	return n;
};
const counts = (store) => {
	const out = { plain: 0, server: 0, account: 0 };
	for (const r of store.db.prepare("SELECT enc, COUNT(*) AS n FROM messages GROUP BY enc").all()) out[["plain", "server", "account"][r.enc]] += r.n;
	return out;
};

test("server key: text never reaches the disk, and everything still works", async () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "messages.sqlite"));
	store.setCrypto(serverCrypto(dir));
	store.insert("u", "n", "#c", msg("1", `hello ${MARK} https://example.com`, { highlight: true }));
	store.insert("u", "n", "#c", msg("2", "second line"));
	store.insert("u", "n", "#c", msg("3", "mine", { self: true }));
	store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	assert.equal(onDisk(dir), false, "the text isn't in the database files");
	assert.equal(fs.statSync(path.join(dir, "history.key")).mode & 0o777, 0o600);

	assert.deepEqual(store.before("u", "n", "#c", Date.now(), 10).map((m) => m.text), [`hello ${MARK} https://example.com`, "second line", "mine"]);
	assert.equal((await store.mentions("u")).length, 1);
	assert.equal((await store.withLinks("u")).length, 1);
	assert.deepEqual(store.unreadSince("u", "n", "#c", 0), { unread: 2, highlights: 1 });
	assert.equal(store.wroteIn("u", "n", "#c"), true);
	assert.deepEqual((await store.search("u", { query: MARK.toUpperCase() })).map((r) => r.msg.id), ["1"], "search reads through encrypted rows (any case)");
	assert.deepEqual((await store.search("u", { query: "from:alice second" })).map((r) => r.msg.id), ["2"]);
	const r = store.mutate("u", "n", "1", (m) => void (m.reactions = { "👍": ["bob"] }));
	assert.deepEqual(r.msg.reactions, { "👍": ["bob"] });
	assert.deepEqual(store.get("u", "n", "1").msg.reactions, { "👍": ["bob"] });
});

test("a row can't be moved to another message or account (associated data)", () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "messages.sqlite"));
	store.setCrypto(serverCrypto(dir));
	store.insert("u", "n", "#c", msg("1", "secret one"));
	store.insert("v", "n", "#c", msg("2", "other account"));
	const data = store.db.prepare("SELECT data FROM messages WHERE uid='u' AND mid='1'").get().data;
	store.db.prepare("UPDATE messages SET data=? WHERE uid='v' AND mid='2'").run(data);
	const errors = console.error;
	console.error = () => {};
	try {
		assert.equal(store.get("v", "n", "2").locked, true, "unreadable, not someone else's message");
	} finally {
		console.error = errors;
	}
});

test("turning it on converts existing history, scrubs the old text, and turning it off converts back", async () => {
	const dir = tmpdir();
	// An old database: the schema from before encryption, with plain rows
	const old = new DatabaseSync(path.join(dir, "messages.sqlite"));
	old.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, net TEXT NOT NULL, buf TEXT NOT NULL, mid TEXT NOT NULL, time INTEGER NOT NULL, type TEXT NOT NULL, nick TEXT, text TEXT, data TEXT NOT NULL);
		CREATE UNIQUE INDEX messages_mid ON messages(uid, net, mid);
		CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
		CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
		CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text); END;
		CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text); INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;`);
	const ins = old.prepare("INSERT INTO messages (uid, net, buf, mid, time, type, nick, text, data) VALUES (?,?,?,?,?,?,?,?,?)");
	for (let i = 1; i <= 1200; i++) {
		const m = msg(String(i), i === 7 ? `old ${MARK} www.example.org` : `line ${i}`, i === 7 ? { highlight: true, self: false } : i % 10 ? {} : { self: true });
		ins.run("u", "n", "#c", m.id, m.time, m.type, m.nick, m.text, JSON.stringify(m));
	}
	old.close();
	assert.equal(onDisk(dir), true, "plain to begin with");

	const store = new MessageStore(path.join(dir, "messages.sqlite"));
	assert.equal((await store.mentions("u")).length, 1, "flags read out of the old rows");
	assert.equal((await store.withLinks("u")).length, 1);
	assert.equal(store.unreadSince("u", "n", "#c", 0).unread, 1200 - 120);
	store.setCrypto(serverCrypto(dir));
	assert.equal(convertAll(store), 1200);
	assert.deepEqual(counts(store), { plain: 0, server: 1200, account: 0 });
	assert.equal(onDisk(dir), false, "no copy of the text left in the database, its index or the WAL");
	assert.equal((await store.search("u", { query: MARK })).length, 1);
	assert.equal((await store.mentions("u"))[0].msg.text, `old ${MARK} www.example.org`);

	store.setCrypto(new HX.HistoryCrypto({ mode: "off", serverKey: HX.loadServerKey(path.join(dir, "history.key")) }));
	assert.equal(convertAll(store), 1200);
	assert.deepEqual(counts(store), { plain: 1200, server: 0, account: 0 });
	assert.equal((await store.search("u", { query: MARK })).length, 1, "the full-text index works again");
});

test("account keys: readable only while unlocked; written-while-away rows re-sealed on unlock", async () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "messages.sqlite"));
	const hc = serverCrypto(dir, "account");
	store.setCrypto(hc);
	store.insert("u", "n", "#c", msg("1", "before the key existed"));
	const kek = HX.deviceKey("cookie-token", "u");
	const { rec, priv } = await HX.enrol("u", "correct horse", kek, "th1");
	hc.setAccount("u", rec);
	hc.unlock("u", priv);
	store.insert("u", "n", "#c", msg("2", `while here ${MARK}`));
	assert.match(store.db.prepare("SELECT data FROM messages WHERE mid='2'").get().data, /^k1\./);
	convertAll(store);
	assert.deepEqual(counts(store), { plain: 0, server: 0, account: 2 }, "the server-key row moved to the account key");

	hc.lock("u");
	store.insert("u", "n", "#c", msg("3", "while away"));
	assert.match(store.db.prepare("SELECT data FROM messages WHERE mid='3'").get().data, /^e1:/);
	assert.deepEqual(store.before("u", "n", "#c", Date.now(), 10), [], "nothing readable while locked");
	assert.equal(store.get("u", "n", "3").locked, true);
	assert.equal(store.mutate("u", "n", "3", () => {}).locked, true);
	assert.equal((await store.search("u", { query: MARK })).length, 0);

	assert.equal(await HX.unwrapWithPassword(rec, "u", "wrong"), null);
	assert.equal(HX.unwrapWithDevice(rec, "u", HX.deviceKey("other-cookie", "u"), "th1"), null);
	const back = HX.unwrapWithDevice(rec, "u", kek, "th1");
	assert.ok(back && HX.matches(rec, back));
	hc.unlock("u", back);
	assert.deepEqual(store.before("u", "n", "#c", Date.now(), 10).map((m) => m.id), ["1", "2", "3"]);
	convertAll(store);
	assert.match(store.db.prepare("SELECT data FROM messages WHERE mid='3'").get().data, /^k1\./, "re-sealed with a fast key");
	assert.equal(onDisk(dir), false);
});

test("an earlier password still opens the key after an admin reset", async () => {
	const { rec, priv } = await HX.enrol("u", "first password", null, null);
	await HX.addPasswordWrap(rec, "u", priv, "second password", { keepOld: true });
	assert.equal((await HX.unwrapWithPassword(rec, "u", "first password")).index, 1);
	assert.equal((await HX.unwrapWithPassword(rec, "u", "second password")).index, 0);
	await HX.addPasswordWrap(rec, "u", priv, "third password");
	assert.equal(await HX.unwrapWithPassword(rec, "u", "first password"), null, "a change by the user drops the old ones");
});

test("changes for a locked message wait in the queue, sealed", async () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "messages.sqlite"));
	const hc = serverCrypto(dir, "account");
	store.setCrypto(hc);
	const { rec, priv } = await HX.enrol("u", "pw-pw-pw-pw", null, null);
	hc.setAccount("u", rec);
	store.queueOp("u", "n", { k: "peerEdit", msgid: "1", by: { nick: "a" }, text: `edited ${MARK}` });
	store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	assert.equal(onDisk(dir), false);
	assert.deepEqual(store.takeOps("u"), [], "not readable while locked, and kept");
	hc.unlock("u", priv);
	const ops = store.takeOps("u");
	assert.equal(ops[0].op.text, `edited ${MARK}`);
	assert.deepEqual(store.takeOps("u"), [], "taken once");
});

test("a missing key file stops an encrypted server from starting rather than storing plain text", async () => {
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const home = tmpdir();
	fs.writeFileSync(path.join(home, "history.key"), "not a key\n");
	assert.throws(() => new OrivelServer({ ...loadConfig(home), history: { encrypt: "server" }, securityCheck: false }), /history key/);
});
