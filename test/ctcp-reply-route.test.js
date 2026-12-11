// /ctcp says "any answer will appear here": the answer must be shown in that window, not the status window.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("CTCP answers go to the window the /ctcp was sent from", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-ctcp-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel" }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
		await wait(300);
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: r.headers.get("set-cookie").split(";")[0] } });
		const inbox = [];
		ws.on("message", (d) => inbox.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await wait(200);
		ircd.send(":Kel!k@h JOIN #help");
		await wait(200);
		const shown = (re) => inbox.filter((m) => m.t === "msg" && m.msg.type === "ctcp" && re.test(m.msg.text)).map((m) => m.bufId);

		// Asked from #help: the VERSION answer lands in #help (nick matched case-insensitively)
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/#help", text: "/ctcp louise30 version" }));
		const sent = await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[0] === "louise30", 2000);
		assert.equal(sent.params[1], "\x01VERSION\x01");
		ircd.send(":Louise30!l@h NOTICE Kel :\x01VERSION mIRC v7.77\x01");
		await wait(300);
		assert.deepEqual(shown(/VERSION mIRC/), ["n1/#help"]);

		// Someone else's unasked answer, or another verb, still goes to the status window
		ircd.send(":bob!b@h NOTICE Kel :\x01VERSION HexChat\x01");
		ircd.send(":louise30!l@h NOTICE Kel :\x01TIME Thu Dec 11\x01");
		await wait(300);
		assert.deepEqual(shown(/HexChat/), ["n1/*server*"]);
		assert.deepEqual(shown(/TIME Thu/), ["n1/*server*"]);

		// PING from #help: shown there with the round trip
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/#help", text: "/ctcp louise30 PING 1765450000" }));
		await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[1] === "\x01PING 1765450000\x01", 2000);
		ircd.send(":louise30!l@h NOTICE Kel :\x01PING 1765450000\x01");
		await wait(300);
		assert.deepEqual(shown(/^CTCP reply PING 1765450000 \(\d+\.\d\d s\)$/), ["n1/#help"]);

		// Asked from the status window: answers stay there
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/*server*", text: "/ctcp carol VERSION" }));
		await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[0] === "carol", 2000);
		ircd.send(":carol!c@h NOTICE Kel :\x01VERSION irssi\x01");
		await wait(300);
		assert.deepEqual(shown(/irssi/), ["n1/*server*"]);
		ws.close();
	} finally {
		await server.close();
		await ircd.close();
	}
});
