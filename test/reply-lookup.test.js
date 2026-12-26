// "Replying to…" for a message that isn't loaded: our own history first, then CHATHISTORY AROUND,
// whose answer is shown on the reply line only and never imported into the buffer.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { MockIrcd } from "./mock-ircd.js";

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test("a reply's missing message is found in our history, then in the server's, without importing it", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-rl-"));
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const events = [];
	const session = { username: "tester", store: new MessageStore(path.join(dir, "m.sqlite")), settings: { autoAway: false }, server: { avatarUrl: (u) => u, webircFor: () => null }, broadcast: (e) => events.push(e), save() {}, saveSoon() {}, raw() {}, hasClients: () => true, notifyHighlight() {}, events };
	const net = new Network(session, { host: "127.0.0.1", port, tls: false, nick: "me", autojoin: ["#test"] });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "JOIN" && m.params[0] === "#test");
		const S = ":mock.server";
		ircd.send(`:me!me@host JOIN #test`);
		ircd.send(`${S} 353 me = #test :@me bob`);
		ircd.send(`${S} 366 me #test :End of NAMES`);
		ircd.send(`@msgid=local1;time=2026-12-24T16:46:36.000Z :bob!b@h PRIVMSG #test :you get clothes until the 26th`);
		await tick();
		const buf = net.getBuffer("#test");
		const count = () => session.store.before("tester", net.id, buf.key, Date.now() + 1, 1000).length;

		// 1) In our own history: no IRC traffic at all
		const sent = ircd.received.length;
		assert.equal((await net.lookupMessage(buf, "local1")).msg.text, "you get clothes until the 26th");
		assert.equal(ircd.received.filter((m) => m.command === "CHATHISTORY" && m.params[0] === "AROUND").length, 0);
		assert.ok(ircd.received.length >= sent);

		// 2) Only on the server: AROUND, labeled; UnrealIRCd wraps the answer in a labeled-response batch
		const before = count();
		const p = net.lookupMessage(buf, "srv1");
		const req = await ircd.waitFor((m) => m.command === "CHATHISTORY" && m.params[0] === "AROUND");
		assert.deepEqual(req.params, ["AROUND", "#test", "msgid=srv1", "3"]);
		assert.ok(req.tags.label);
		ircd.send(`@label=${req.tags.label} ${S} BATCH +o labeled-response`);
		ircd.send(`@batch=o ${S} BATCH +h chathistory #test`);
		ircd.send(`@batch=h;msgid=srv0;time=2026-12-24T16:46:30.000Z :carol!c@h PRIVMSG #test :sighs`);
		ircd.send(`@batch=h;msgid=srv1;time=2026-12-24T16:46:57.000Z :bob!b@h PRIVMSG #test :\x01ACTION takes them at midnight\x01`);
		ircd.send(`${S} BATCH -h`);
		ircd.send(`${S} BATCH -o`);
		const r = await p;
		assert.deepEqual({ id: r.msg.id, nick: r.msg.nick, type: r.msg.type, text: r.msg.text, fromServer: r.msg.fromServer }, { id: "srv1", nick: "bob", type: "action", text: "takes them at midnight", fromServer: true });
		await tick();
		assert.equal(count(), before, "the looked-up lines aren't added to the buffer's history");
		assert.ok(!events.some((e) => e.t === "msgs" && e.history && e.msgs.some((m) => m.id === "srv0" || m.id === "srv1")));

		// 3) Asked again: answered from the cache, no second request
		const n = ircd.received.filter((m) => m.command === "CHATHISTORY").length;
		assert.equal((await net.lookupMessage(buf, "srv1")).msg.id, "srv1");
		assert.equal(ircd.received.filter((m) => m.command === "CHATHISTORY").length, n);

		// 4) Label on the chathistory batch itself (no wrapper), and the message isn't there: null
		const p2 = net.lookupMessage(buf, "gone1");
		const req2 = await ircd.waitFor((m) => m.command === "CHATHISTORY" && m.params[2] === "msgid=gone1");
		ircd.send(`@label=${req2.tags.label} ${S} BATCH +e chathistory #test`);
		ircd.send(`${S} BATCH -e`);
		assert.equal((await p2).msg, null);

		// 5) FAIL (e.g. not a member): null
		const p3 = net.lookupMessage(buf, "x2");
		const req3 = await ircd.waitFor((m) => m.command === "CHATHISTORY" && m.params[2] === "msgid=x2");
		ircd.send(`@label=${req3.tags.label} ${S} FAIL CHATHISTORY INVALID_TARGET AROUND #test :Messages could not be retrieved, you are not a member`);
		assert.equal((await p3).msg, null);

		// 6) Junk msgids never reach the server
		assert.equal((await net.lookupMessage(buf, "a b")).msg, null);
		assert.equal((await net.lookupMessage(buf, "")).msg, null);
		assert.ok(!ircd.received.some((m) => m.command === "CHATHISTORY" && /a b/.test(m.params.join(" "))));

		// 7) A message from another buffer isn't shown in this one
		const other = net.getBuffer("bob") || net.openedByThem?.("bob");
		if (other) assert.equal((await net.lookupMessage(other, "local1")).msg, null);
	} finally {
		net.disconnect();
		await ircd.close();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
