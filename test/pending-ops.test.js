// Changes that arrive for messages we can't read yet: kept only when an unlock can ever apply them, and bounded.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";
import * as HX from "../server/history-crypto.js";

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "orivel-po-"));
const msg = (id, text) => ({ id, time: 1_700_000_000_000 + Number(id), type: "message", nick: "alice", text });
const crypto = (dir, mode) => new HX.HistoryCrypto({ mode, serverKey: HX.loadServerKey(path.join(dir, "history.key"), { create: true }) });
const count = (store, uid = "u") => store.db.prepare("SELECT COUNT(*) AS n FROM pending_ops WHERE uid=?").get(uid).n;
const op = (i) => ({ k: "react", msgid: "m" + i, nick: "bob", emoji: "👍", remove: false });

async function accountStore() {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	const hc = crypto(dir, "account");
	store.setCrypto(hc);
	const kek = HX.deviceKey("cookie", "u");
	const { rec, priv } = await HX.enrol("u", "pw", kek, "th1");
	hc.setAccount("u", rec);
	hc.unlock("u", priv);
	return { store, hc };
}

test("a change for a locked message is kept for the unlock, then applied once", async () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	const hc = crypto(dir, "account");
	store.setCrypto(hc);
	const kek = HX.deviceKey("cookie", "u");
	const { rec, priv } = await HX.enrol("u", "pw", kek, "th1");
	hc.setAccount("u", rec);
	hc.unlock("u", priv);
	store.insert("u", "n", "#c", msg("1", "hello"));
	hc.lock("u");
	assert.equal(store.queueOp("u", "n", op(1)), true);
	assert.equal(count(store), 1);
	assert.deepEqual(store.takeOps("u"), [], "still locked: stays queued");
	assert.equal(count(store), 1);
	hc.unlock("u", priv);
	const got = store.takeOps("u");
	assert.equal(got.length, 1);
	assert.equal(got[0].op.msgid, "m1");
	assert.equal(count(store), 0, "taken once, gone from the queue");
});

test("server mode never queues: a locked row there is locked for good", () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	store.setCrypto(crypto(dir, "server"));
	assert.equal(store.queueOp("u", "n", op(1)), false);
	assert.equal(count(store), 0);
	// rows sealed with a replaced key file read as locked, and nothing piles up for them
	store.insert("u", "n", "#c", msg("1", "sealed with the first key"));
	fs.unlinkSync(path.join(dir, "history.key"));
	store.setCrypto(crypto(dir, "server"));
	assert.equal(store.get("u", "n", "1").locked, true, "the old key is gone: no recovery");
	assert.equal(store.queueOp("u", "n", op(1)), false);
	assert.equal(count(store), 0);
});

test("an account with no key of its own never queues", async () => {
	const dir = tmpdir();
	const store = new MessageStore(path.join(dir, "m.sqlite"));
	store.setCrypto(crypto(dir, "account"));
	assert.equal(store.queueOp("nokey", "n", op(1)), false);
	assert.equal(count(store, "nokey"), 0);
});

test("at most the newest 1,000 changes are kept per account", async () => {
	const { store } = await accountStore();
	for (let i = 0; i < 1010; i++) store.queueOp("u", "n", op(i));
	store.queueOp("other", "n", op(0)); // another account is not counted against this one
	assert.equal(count(store), 1000);
	const ids = store.db.prepare("SELECT data FROM pending_ops WHERE uid='u' ORDER BY id").all();
	assert.equal(ids.length, 1000);
	const newest = store.db.prepare("SELECT MAX(id) AS m FROM pending_ops WHERE uid='u'").get().m;
	assert.ok(newest >= 1010, "the newest are the ones kept");
});

test("expiring old messages also expires old queued changes", async () => {
	const { store } = await accountStore();
	store.queueOp("u", "n", op(1));
	store.queueOp("u", "n", op(2));
	store.db.prepare("UPDATE pending_ops SET time = ? WHERE id = (SELECT MIN(id) FROM pending_ops)").run(Date.now() - 40 * 86400_000);
	assert.equal(count(store), 2);
	await store.prune(30);
	assert.equal(count(store), 1, "the 40-day-old note goes, the recent one stays");
});
