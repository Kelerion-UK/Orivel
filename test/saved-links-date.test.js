import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";
import { UserSession } from "../server/session.js";

const store = () => new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-saved-")), "m.sqlite"));
const msg = (id, time, text) => ({ id, time, type: "message", nick: "bob", text });

test("links and jump-to-date read the right messages", async () => {
	const s = store();
	s.insert("u", "n", "#a", msg("1", 1000, "see https://example.org/x"));
	s.insert("u", "n", "#a", msg("2", 2000, "nothing"));
	s.insert("u", "n", "#b", msg("3", 3000, "www.example.net"));
	assert.deepEqual((await s.withLinks("u")).map((r) => r.msg.id), ["3", "1"]);
	assert.deepEqual((await s.withLinks("u", { net: "n", buf: "#a" })).map((r) => r.msg.id), ["1"]);
	assert.deepEqual((await s.withLinks("other")), []);
	assert.deepEqual(s.from("u", "n", "#a", 1500).map((r) => r.msg.id), ["2"]);
});

test("saved messages survive Clear history but not a deletion", () => {
	const st = store();
	st.insert("u", "n", "#a", msg("1", 1000, "keep me"));
	st.insert("u", "n", "#a", msg("2", 2000, "delete me"));
	const s = { username: "u", store: st, data: {}, save() {} };
	const call = (name, ...a) => UserSession.prototype[name].call(s, ...a);
	assert.equal(call("saveMessage", { id: "n" }, { key: "#a" }, "1", true).ok, true);
	assert.equal(call("saveMessage", { id: "n" }, { key: "#a" }, "2", true).ok, true);
	assert.equal(call("saveMessage", { id: "n" }, { key: "#a" }, "nope", true).ok, false);
	st.hide("u", "n", "#a", ["2"]);
	assert.deepEqual(call("savedMessages").map((r) => r.msg.id), ["1"]);
	st.deleteBuffer("u", "n", "#a");
	assert.deepEqual(call("savedMessages").map((r) => r.msg.id), ["1"]);
	call("saveMessage", { id: "n" }, { key: "#a" }, "1", false);
	assert.deepEqual(call("savedMessages"), []);
});
