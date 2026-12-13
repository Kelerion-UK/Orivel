import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { MockIrcd } from "./mock-ircd.js";

function session() {
	const events = [];
	return {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-nick-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// InspIRCd 3 holds back the reply to a labeled /nick and writes its source after the rename,
// so it arrives as ":new!u@h NICK new", alone or (with a MODE -r) in a labeled-response batch.
async function changeNick(reply) {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "PH" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(100);
		ircd.send(":PH!u@h JOIN #c");
		ircd.send(":mock.server 353 PH = #c :PH other");
		ircd.send(":mock.server 366 PH #c :End");
		await wait(100);
		handleCommand(net, net.buffers.get("*server*"), "/nick PaleHorse");
		const sent = await ircd.waitFor((m) => m.command === "NICK" && m.params[0] === "PaleHorse");
		for (const line of reply(sent.tags.label)) ircd.send(line);
		await wait(150);
		const chan = net.getBuffer("#c");
		// echo-message: the next line comes back from the new nick and must count as ours
		ircd.send(":PaleHorse!u@h PRIVMSG #c :hello");
		await wait(100);
		return { s, net, chan };
	} finally {
		net.disconnect();
		await ircd.close();
	}
}

for (const [name, reply] of [
	["a single labeled NICK", (L) => [`@label=${L} :PaleHorse!u@h NICK :PaleHorse`]],
	[
		"a labeled-response batch",
		(L) => [
			`@label=${L} :mock.server BATCH +b1 labeled-response`,
			"@batch=b1 :PaleHorse!u@h NICK :PaleHorse",
			"@batch=b1 :mock.server MODE PaleHorse -r",
			":mock.server BATCH -b1",
		],
	],
]) {
	test(`own nick change that InspIRCd 3 sends from the new nick (${name})`, async () => {
		const { s, net, chan } = await changeNick(reply);
		assert.equal(net.nick, "PaleHorse");
		const nick = s.events.find((e) => e.t === "nick");
		assert.deepEqual([nick.from, nick.to], ["PH", "PaleHorse"]);
		const shown = s.events.filter((e) => e.t === "msg" && e.msg.type === "nick").map((e) => e.msg);
		assert.ok(shown.some((m) => m.nick === "PH" && m.text === "PaleHorse" && m.self), "the change is shown in the channel");
		assert.ok(chan.members.has("palehorse") && !chan.members.has("ph"));
		const hello = s.events.find((e) => e.t === "msg" && e.msg.text === "hello").msg;
		assert.equal(hello.self, true);
	});
}

test("another user's NICK isn't taken for ours", async () => {
	const s = session();
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", port, tls: false, nick: "PH" });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
		await wait(100);
		ircd.send(":PH!u@h JOIN #c");
		ircd.send(":mock.server 353 PH = #c :PH bob");
		ircd.send(":mock.server 366 PH #c :End");
		await wait(100);
		ircd.send(":bob!u@h NICK :Robert");
		await wait(100);
		assert.equal(net.nick, "PH");
		const nick = s.events.find((e) => e.t === "nick");
		assert.deepEqual([nick.from, nick.to], ["bob", "Robert"]);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
