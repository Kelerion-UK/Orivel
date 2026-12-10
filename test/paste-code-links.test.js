import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIrcUrl } from "../client/src/lib/irc-url.js";
import { UserSession } from "../server/session.js";

test("irc:// links", () => {
	assert.deepEqual(parseIrcUrl("irc://irc.example.org/chat"), { host: "irc.example.org", port: 6667, tls: false, nick: null, channel: "#chat" });
	assert.deepEqual(parseIrcUrl("ircs://Irc.Example.org:7000/%23a?key=x"), { host: "irc.example.org", port: 7000, tls: true, nick: null, channel: "#a" });
	assert.equal(parseIrcUrl("irc://[2001:db8::1]/").host, "2001:db8::1");
	assert.equal(parseIrcUrl("irc://h/bob,isuser").nick, "bob");
	assert.equal(parseIrcUrl("ircs://h/").channel, null);
	for (const bad of ["http://h/", "irc://h/a%0d%0aQUIT", "irc://h/a%20b", "irc://h:99999/", "irc:///x", "irc://h/%zz"]) assert.equal(parseIrcUrl(bad), null, bad);
});

test("drafts: shared with other windows, capped, and never a password", () => {
	const got = [];
	const other = { readyState: 1, send: (x) => got.push(JSON.parse(x)) };
	const me = { readyState: 1, send: () => assert.fail("not echoed to the sender") };
	const s = { data: {}, sockets: new Set([me, other]), saveSoon() {}, guest: true };
	const set = (bufId, text) => UserSession.prototype.setDraft.call(s, me, { bufId, text });
	set("n/#a", "half a thought");
	assert.equal(s.data.drafts["n/#a"], "half a thought");
	assert.deepEqual(got.at(-1), { t: "draft", bufId: "n/#a", text: "half a thought" });
	set("n/#a", "/msg NickServ identify hunter2");
	assert.equal(s.data.drafts["n/#a"], undefined);
	for (let i = 0; i < 30; i++) set("n/" + i, "x");
	assert.equal(Object.keys(s.data.drafts).length, 20);
});

test("backticks make code, but not inside a nick", async (t) => {
	let splitCode;
	try {
		({ splitCode } = await import("../client/src/lib/format.js"));
	} catch {
		return t.skip("client libraries not installed");
	}
	const code = (s) => splitCode(s).filter((p) => p.type === "code").map((p) => p.text);
	assert.deepEqual(code("run `npm test` now, then `ls`."), ["npm test", "ls"]);
	assert.deepEqual(code("ka`ziah and mo`: hi"), []);
	assert.deepEqual(code("```\nline 1\nline 2\n```"), ["line 1\nline 2"]);
});
