// The list of everyone you've had direct messages with: dates, counts, and no channels or silent windows in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageStore } from "../server/storage.js";
import { UserSession } from "../server/session.js";
import { pickDMs } from "../client/src/lib/past-dms.js";

function fill() {
	const s = new MessageStore(":memory:");
	let n = 0;
	const put = (buf, time, nick, o = {}) => s.insert("u", o.net || "n", buf, { id: "x" + ++n, time, type: "message", nick, text: "hi", ...o });
	put("bob", 1000, "me", { self: true });
	put("bob", 2000, "Bob");
	put("bob", 9000, "Bob", { type: "join" });
	put("{al}", 3000, "{Al}");
	put("quiet", 4000, "quiet", { type: "whois" });
	put("#chan", 5000, "Bob");
	put("*server*", 6000, "irc");
	put("zoe", 7000, "me", { self: true });
	for (let i = 0; i < 30; i++) put("busy", 100 + i, "Busy");
	put("carol", 8000, "Carol", { net: "n2" });
	s.insert("other", "n", "secret", { id: "o", time: 1, type: "message", nick: "secret", text: "hi" });
	return s;
}

test("conversations: first, last and count of what was said, for the keys asked for", async () => {
	const s = fill();
	const got = await s.conversations("u", "n", (k) => !/^[#*]/.test(k), { countMax: 20 });
	assert.deepEqual(got.map((c) => [c.key, c.first, c.last, c.count, c.more]), [
		["bob", 1000, 2000, 2, false],
		["busy", 100, 129, 20, true],
		["zoe", 7000, 7000, 1, false],
		["{al}", 3000, 3000, 1, false],
	]);
	// straight to each conversation by its index
	const plan = s.db.prepare("EXPLAIN QUERY PLAN SELECT buf FROM messages WHERE uid=? AND net=? AND buf > ? ORDER BY buf LIMIT 1").all("u", "n", "").map((r) => r.detail).join(" ");
	assert.match(plan, /USING COVERING INDEX \S+ \(uid=\? AND net=\? AND buf>\?\)/);
	assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test("the session's list covers every network, with nicks as people write them", async () => {
	const fold = (x) => x.toLowerCase();
	const net = (id, buffers = []) => ({ id, fold, conn: null, buffers: new Map(buffers) });
	const me = { username: "u", store: fill(), networks: new Map([["n", net("n", [["zoe", { name: "ZOE" }]])], ["n2", net("n2")]]) };
	const list = await UserSession.prototype.pastDMs.call(me);
	assert.deepEqual(list.map((r) => r.netId + "/" + r.name).sort(), ["n/Bob", "n/Busy", "n/ZOE", "n/{Al}", "n2/Carol"]);
	assert.ok(list.every((r) => !("nicks" in r)));
});

test("filter and sort", () => {
	const rows = [{ name: "Bob", last: 5, first: 1, count: 2 }, { name: "amy", last: 9, first: 3, count: 7 }, { name: "Bobby", last: 7, first: 2, count: 2 }];
	const names = (o) => pickDMs(rows, o).map((r) => r.name);
	assert.deepEqual(names(), ["amy", "Bobby", "Bob"]);
	assert.deepEqual(names({ q: " BOB " }), ["Bobby", "Bob"]);
	assert.deepEqual(names({ by: "name", desc: false }), ["amy", "Bob", "Bobby"]);
	assert.deepEqual(names({ by: "first", desc: false }), ["Bob", "Bobby", "amy"]);
	assert.deepEqual(names({ by: "count" }), ["amy", "Bobby", "Bob"]); // the same count: the newer first
});
