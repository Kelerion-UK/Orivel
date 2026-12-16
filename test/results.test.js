import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { handleCommand } from "../server/commands.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function setup() {
	const events = [];
	const s = {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-res-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		focus() {},
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
	};
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const net = new Network(s, { name: "Example Chat", host: "127.0.0.1", port, tls: false, nick: "Kestrel" });
	net.connect();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END");
	await wait(300);
	net.requestTimeoutMs = 400;
	const server = net.buffers.get("*server*");
	const shown = () => events.filter((e) => e.t === "msg").map((e) => e.msg.text);
	const run = async (input, buf = server, opts = {}) => {
		events.length = 0;
		const n = ircd.received.length;
		handleCommand(net, buf, input, opts);
		await wait(120);
		return ircd.received.slice(n).filter((m) => !["PING", "PONG", "WHO", "MODE"].includes(m.command) || ircd.received.slice(n).length === 1).pop() || ircd.received.slice(n).pop();
	};
	return { net, ircd, events, server, shown, run };
}

test("/who * shows every reply (Orivel normally keeps WHO replies to itself)", async () => {
	const { net, ircd, shown, run } = await setup();
	try {
		assert.ok(net.conn.has("labeled-response"));
		const sent = await run("/who *");
		assert.equal(sent.command, "WHO");
		const L = sent.tags.label;
		assert.ok(L, "the command is labelled");
		ircd.send(`@label=${L} :srv BATCH +w labeled-response`);
		ircd.send(`@batch=w :srv 352 Kestrel #help kel The.Tuchuk.Plains irc1.example.net Kestrel H*@ :0 Kestrel`);
		ircd.send(`@batch=w :srv 352 Kestrel * myname CA4AF80D.IP irc2.example.net {bright\`star}TK G :0 Bright Star`);
		ircd.send(`@batch=w :srv 315 Kestrel * :End of /WHO list.`);
		ircd.send(`:srv BATCH -w`);
		await wait();
		assert.deepEqual(shown(), [
			"Kestrel (kel@The.Tuchuk.Plains) in #help · H*@ · irc1.example.net · Kestrel",
			"{bright`star}TK (myname@CA4AF80D.IP) · G · irc2.example.net · Bright Star",
			"* End of /WHO list.",
		]);
		await wait(500);
		assert.equal(shown().length, 3, "no 'no reply' message afterwards");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("a command the server only acknowledges says so; silence is reported; /names and ban lists show", async () => {
	const { net, ircd, shown, run } = await setup();
	try {
		let sent = await run("/raw SETHOST nice.host");
		ircd.send(`@label=${sent.tags.label} :srv ACK`);
		await wait();
		assert.deepEqual(shown(), ["✓ /raw SETHOST nice.host — done (the server sent no reply)"]);

		sent = await run("/foo bar");
		assert.equal(sent.command, "FOO");
		await wait(600);
		assert.deepEqual(shown(), [], "no answer: nothing is said (custom commands often don't answer)");

		// A custom action marked "server sends no reply": sent unlabelled, and nothing is said.
		sent = await run("/mymodule do-thing", undefined, { quiet: true });
		assert.equal(sent.command, "MYMODULE");
		assert.equal(sent.tags?.label, undefined);
		await wait(600);
		assert.deepEqual(shown(), []);

		sent = await run("/names #help");
		ircd.send(`@label=${sent.tags.label} :srv BATCH +n labeled-response`);
		ircd.send(`@batch=n :srv 353 Kestrel = #help :@Kestrel +i bob`);
		ircd.send(`@batch=n :srv 366 Kestrel #help :End of /NAMES list.`);
		ircd.send(`:srv BATCH -n`);
		await wait();
		assert.deepEqual(shown(), ["#help: @Kestrel +i bob", "#help End of /NAMES list."]);

		sent = await run("/mode #help +b");
		ircd.send(`@label=${sent.tags.label} :srv BATCH +b labeled-response`);
		ircd.send(`@batch=b :srv 367 Kestrel #help *!*@spam.example Kestrel 1764300000`);
		ircd.send(`@batch=b :srv 368 Kestrel #help :End of Channel Ban List`);
		ircd.send(`:srv BATCH -b`);
		await wait();
		assert.match(shown()[0], /^#help ban: \*!\*@spam\.example \(set by Kestrel /);
		assert.equal(shown()[1], "#help End of Channel Ban List");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/join doesn't suddenly show the names list; errors still show; servers without labeled-response work too", async () => {
	const { net, ircd, shown, run, server } = await setup();
	try {
		let sent = await run("/join #new");
		ircd.send(`@label=${sent.tags.label} :srv BATCH +j labeled-response`);
		ircd.send(`@batch=j :Kestrel!k@h JOIN #new`);
		ircd.send(`@batch=j :srv 353 Kestrel = #new :@Kestrel`);
		ircd.send(`@batch=j :srv 366 Kestrel #new :End of /NAMES list.`);
		ircd.send(`:srv BATCH -j`);
		await wait();
		assert.ok(!shown().some((t) => /NAMES|@Kestrel$/.test(t)), "only the join itself");

		sent = await run("/mode #nope +i");
		ircd.send(`@label=${sent.tags.label} :srv 403 Kestrel #nope :No such channel`);
		await wait(600);
		assert.deepEqual(shown(), ["#nope: No such channel"], "the error, and no 'no reply' after it");

		// A server without labeled-response
		net.conn.caps.enabled.delete("labeled-response");
		sent = await run("/who bob");
		assert.equal(sent.tags.label, undefined);
		ircd.send(`:srv 352 Kestrel * b h s bob H :0 Bob`);
		ircd.send(`:srv 315 Kestrel bob :End of /WHO list.`);
		await wait();
		assert.deepEqual(shown(), ["bob (b@h) · H · s · Bob", "bob End of /WHO list."]);

		// Commands handled inside Orivel also answer
		handleCommand(net, server, "/close", {});
		handleCommand(net, server, "/connect", {});
		handleCommand(net, server, "/unignore nobody", {});
		await wait(50);
		assert.match(shown().slice(-3).join(" | "), /can't be closed.*already connected.*isn't on your ignore list/);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("replies to a command typed in a channel appear in that channel", async () => {
	const { net, ircd, events, run } = await setup();
	try {
		ircd.send(":Kestrel!k@h JOIN #help");
		await wait();
		const chan = net.getBuffer("#help");
		const sent = await run("/stats u", chan);
		ircd.send(`@label=${sent.tags.label} :srv BATCH +s labeled-response`);
		ircd.send(`@batch=s :srv 242 Kestrel :Server Up 12 days, 3:04:05`);
		ircd.send(`@batch=s :srv 219 Kestrel u :End of /STATS report`);
		ircd.send(`:srv BATCH -s`);
		await wait();
		const where = events.filter((e) => e.t === "msg").map((e) => `${e.bufId === chan.id ? "#help" : e.bufId}: ${e.msg.text}`);
		assert.deepEqual(where, ["#help: Server Up 12 days, 3:04:05", "#help: u End of /STATS report"]);
		const unknown = await run("/notacommand", chan);
		ircd.send(`@label=${unknown.tags.label} :srv 421 Kestrel NOTACOMMAND :Unknown command`);
		await wait();
		assert.match(events.filter((e) => e.t === "msg").pop().bufId, /#help$/);
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("/whowas answered in a labeled batch shows only the card; WHOIS of someone gone says so", async () => {
	const { net, ircd, events, shown, run } = await setup();
	try {
		const N = "{vivid}TSP";
		const sent = await run("/whowas " + N);
		assert.equal(sent.command, "WHOWAS");
		const L = sent.tags.label;
		ircd.send(`@label=${L} :srv BATCH +w labeled-response`);
		for (const line of [
			`314 Kestrel ${N} uid462638 20DD5AB1:DCF96115:E1B65E93:IP * :heavenly dreams`,
			`378 Kestrel ${N} :was connecting from uid462638@id-462638.hampstead.irccloud.com 2001:db8::7`,
			`344 Kestrel ${N} RO :was connecting from Romania`,
			`569 Kestrel ${N} 3223 :was connecting from AS3223 [Voxility LLP]`,
			`330 Kestrel ${N} ${N} :was logged in as`,
			`312 Kestrel ${N} irc2.example.net :Mon Dec 14 23:42:53 2026`,
			`369 Kestrel ${N} :End of WHOWAS`,
		])
			ircd.send("@batch=w :srv " + line);
		ircd.send(`:srv BATCH -w`);
		await wait(600);
		const msgs = events.filter((e) => e.t === "msg");
		assert.deepEqual(msgs.map((e) => e.msg.type + ": " + e.msg.text).filter((x) => !x.startsWith("whois")), [], "the card and nothing else");
		assert.equal(msgs[0].msg.extra.account, N);

		const w = await run(`/whois ${N} ${N}`);
		assert.equal(w.command, "WHOIS");
		ircd.send(`${w.tags.label ? `@label=${w.tags.label} ` : ""}:srv 402 Kestrel ${N} :No such server`);
		await wait(600);
		assert.deepEqual(shown(), [], "no hint: a WHOWAS goes out instead");
		const ww = ircd.received.findLast((m) => m.command === "WHOWAS");
		assert.deepEqual(ww?.params, [N, "1"]);
		ircd.send(`:srv 314 Kestrel ${N} uid462638 host.example * :heavenly dreams`);
		ircd.send(`:srv 369 Kestrel ${N} :End of WHOWAS`);
		await wait(600);
		assert.ok(events.some((e) => e.t === "msg" && e.msg.type === "whois" && e.msg.extra?.whowas && e.msg.text.startsWith(`${N} was uid462638@host.example`)), "the WHOWAS card is shown");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});
