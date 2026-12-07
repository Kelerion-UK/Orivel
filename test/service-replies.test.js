// /ns, /cs… typed in a channel or DM: the service's answer shows in that window, not the status window.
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

test("service replies go to the window the /ns or /cs was typed in", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-svc-"));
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
		const shown = (text) => inbox.find((m) => m.t === "msg" && m.msg.text === text)?.bufId;

		// Typed in #help: NickServ's answer lands in #help
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/#help", text: "/ns info shizaru" }));
		const sent = await ircd.waitFor((m) => m.command === "NS", 2000);
		assert.deepEqual(sent.params, ["info", "shizaru"]);
		ircd.send(":NickServ!services@services.example NOTICE Kel :shizaru is Shiz");
		ircd.send(":NickServ!services@services.example NOTICE Kel :Registered: 2 days ago");
		await wait(300);
		assert.equal(shown("shizaru is Shiz"), "n1/#help");
		assert.equal(shown("Registered: 2 days ago"), "n1/#help");

		// Other services' notices are unaffected
		ircd.send(":ChanServ!services@services.example NOTICE Kel :unrelated");
		await wait(200);
		assert.equal(shown("unrelated"), "n1/*server*");

		// Typed in the status window: answers stay there (and #help stops getting them)
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/*server*", text: "/ns glist" }));
		await ircd.waitFor((m) => m.command === "NS" && m.params[0] === "glist", 2000);
		ircd.send(":NickServ!services@services.example NOTICE Kel :List of nicknames in your group:");
		await wait(300);
		assert.equal(shown("List of nicknames in your group:"), "n1/*server*");

		// /cs from #help: ChanServ's answer there
		ws.send(JSON.stringify({ t: "send", netId: "n1", bufId: "n1/#help", text: "/cs access #help list" }));
		await ircd.waitFor((m) => m.command === "CS", 2000);
		ircd.send(":ChanServ!services@services.example NOTICE Kel :Access list for #help:");
		await wait(300);
		assert.equal(shown("Access list for #help:"), "n1/#help");
		ws.close();
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("notify list: a reloaded page still knows who's online, and a quit doesn't forget them", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-notify-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel", notify: ["Pal", "Carla", "Never"] }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	const cookie = (await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) })).headers.get("set-cookie").split(";")[0];
	const load = () =>
		new Promise((res) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
			ws.on("message", (d) => {
				const m = JSON.parse(d);
				if (m.t === "init") {
					ws.close();
					res(Object.fromEntries((m.users?.n1 || []).map((u) => [u.nick, u.online])));
				}
			});
		});
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
		await wait(500);
		// Pal and Carla online (no shared channel, no DM), Never offline
		ircd.send(":mock.server 730 Kel :Pal!p@h,Carla!c@h");
		ircd.send(":mock.server 731 Kel :Never");
		await wait(300);
		assert.deepEqual(await load(), { Pal: true, Carla: true, Never: false });

		// Carla quits: only she goes offline, and she isn't forgotten
		ircd.send(":Carla!c@h QUIT :bye");
		ircd.send(":mock.server 731 Kel :Carla");
		await wait(300);
		assert.deepEqual(await load(), { Pal: true, Carla: false, Never: false });
	} finally {
		await server.close();
		await ircd.close();
	}
});
