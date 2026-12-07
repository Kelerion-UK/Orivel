import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";

test("typing history is kept on the server like .bash_history (no passwords, no repeats)", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hist-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("s3cret!"));
	const histFile = file.replace(/\.json$/, ".history");
	let server = new OrivelServer(config);
	let { port } = await server.listen();
	const login = async () => (await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "s3cret!" }) })).headers.get("set-cookie").split(";")[0];
	const open = (cookie) =>
		new Promise((res) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
			const inbox = [];
			ws.on("message", (d) => {
				const m = JSON.parse(d);
				inbox.push(m);
				if (m.t === "init") res({ ws, inbox, init: m });
			});
		});
	try {
		let cookie = await login();
		const a = await open(cookie);
		const b = await open(cookie);
		assert.deepEqual(a.init.inputHistory, []);
		const W1 = "n1/#help", W2 = "n1/bob";
		for (const [text, bufId] of [["hello there", W1], ["hello there", W1], ["hello there", W2], ["/join #help", W1], ["/oper admin hunter2", W1], ["/msg NickServ IDENTIFY hunter2", W2], ["how do I register?", W1], ["/whois bob", W2]]) a.ws.send(JSON.stringify({ t: "history-add", text, bufId }));
		await new Promise((r) => setTimeout(r, 200));
		const expected = [
			{ b: W1, t: "hello there" },
			{ b: W2, t: "hello there" }, // same line, other window: kept (no-repeats is per window)
			{ b: W1, t: "/join #help" },
			{ b: W1, t: "how do I register?" },
			{ b: W2, t: "/whois bob" },
		];
		assert.deepEqual(b.inbox.filter((m) => m.t === "history-add").map((m) => ({ b: m.bufId, t: m.text })), expected, "other tabs get new lines, with their window");
		const onDisk = fs.readFileSync(histFile, "utf8");
		assert.ok(!/hunter2/.test(onDisk), "passwords never written");
		assert.equal((fs.statSync(histFile).mode & 0o777).toString(8), "600");
		a.ws.close();
		b.ws.close();

		// Survives a restart of Orivel (and a browser reload)
		await server.close();
		server = new OrivelServer(config);
		({ port } = await server.listen());
		cookie = await login();
		const c = await open(cookie);
		assert.deepEqual(c.init.inputHistory, expected);
		c.ws.close();

		// History from before per-window history (plain strings) still loads, with no window
		await server.close();
		fs.appendFileSync(histFile, JSON.stringify("an old line") + "\n");
		server = new OrivelServer(config);
		({ port } = await server.listen());
		cookie = await login();
		const d = await open(cookie);
		assert.deepEqual(d.init.inputHistory.at(-1), { b: null, t: "an old line" });
		const c2 = d;

		// Clear
		c2.ws.send(JSON.stringify({ t: "history-clear" }));
		await new Promise((r) => setTimeout(r, 150));
		assert.ok(c2.inbox.some((m) => m.t === "history-clear"));
		assert.equal(fs.readFileSync(histFile, "utf8"), "");
		c2.ws.close();
	} finally {
		await server.close();
	}
});

test("↑ history keeps ordinary NickServ commands, never ones with passwords", async () => {
	const { historyIsSecret } = await import("../server/session.js");
	for (const line of ["/ns glist nick", "/ns info Osprey", "/nickserv alist", "/msg NickServ info bob", "/ns status bob", "/ns set email a@b.c"]) assert.equal(historyIsSecret(line), false, line);
	for (const line of ["/ns identify pw", "/NS ID pw", "/ns register pw a@b", "/ns group nick pw", "/ns ghost nick pw", "/ns set password x", "/ns saset bob password x", "/ns setpass bob key pw", "/msg NickServ IDENTIFY pw", "/msg nickserv :identify pw", "/quote PRIVMSG NickServ :identify pw", "/nickserv recover nick pw", "/ns drop nick", "/ns confirm code", "/ns resetpass bob", "/as auth x y", "/identify pw"])
		assert.equal(historyIsSecret(line), true, line);
});
