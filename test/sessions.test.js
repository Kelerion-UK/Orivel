// Settings → Signed-in devices: list the account's sign-ins and sign other devices out.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("signed-in devices: list, sign one out, sign out all others", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sessions-"));
	const home = path.join(dir, "home");
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, push: { allowPrivate: true } });
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	const login = async (ua) => {
		const r = await fetch(`${base}/api/login`, { method: "POST", headers: { "user-agent": ua }, body: JSON.stringify({ username: "alice", password: "pw" }) });
		return r.headers.get("set-cookie").split(";")[0];
	};
	const open = async (cookie, ua) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, "user-agent": ua } });
		ws.inbox = [];
		ws.closed = null;
		ws.on("message", (d) => ws.inbox.push(JSON.parse(d)));
		ws.on("close", (code) => (ws.closed = code));
		await new Promise((res) => ws.on("open", res));
		await wait(150);
		return ws;
	};
	let seq = 0;
	const ask = async (ws, obj) => {
		const reqId = "q" + ++seq;
		ws.send(JSON.stringify({ ...obj, reqId }));
		await wait(200);
		return ws.inbox.find((m) => m.reqId === reqId);
	};
	const me = (cookie) => fetch(`${base}/api/me`, { headers: { cookie } }).then((r) => r.status);
	const FF = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
	const CHROME = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
	const EDGE = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0";
	try {
		const [cDesk, cPhone, cWork] = [await login(FF), await login(CHROME), await login(EDGE)];
		const desk = await open(cDesk, FF);
		const phone = await open(cPhone, CHROME);

		// The phone subscribes to push: that subscription belongs to the phone's sign-in.
		const alice = server.sessions.get("alice");
		alice.data.push = [{ endpoint: "https://push.example/desk", keys: {}, device: "Firefox on Linux", added: 1 }];
		const r0 = await ask(phone, { t: "push-subscribe", sub: { endpoint: "https://127.0.0.1:9/phone", keys: { p256dh: "k", auth: "a" } }, device: "Chrome on Android" });
		assert.ok(r0?.ok, JSON.stringify(r0));

		const r1 = await ask(desk, { t: "sessions" });
		assert.equal(r1.list.length, 3);
		assert.deepEqual(r1.list[0], { ...r1.list[0], device: "Firefox on Linux", current: true, online: true });
		assert.ok(r1.list.find((s) => s.device === "Chrome on Android")?.online);
		assert.equal(r1.list.find((s) => s.device === "Edge on Windows")?.online, false);
		assert.equal(r1.list[0].ip, "127.0.0.1");

		// This window can't sign itself out this way (that's Sign out).
		const self = await ask(desk, { t: "session-signout", id: r1.list[0].id });
		assert.equal(self.removed, 0);

		// Sign the phone out: its window closes, its cookie stops working, its pushes stop.
		const r2 = await ask(desk, { t: "session-signout", id: r1.list.find((s) => s.device === "Chrome on Android").id });
		assert.equal(r2.removed, 1);
		assert.equal(phone.closed, 4001);
		assert.equal(await me(cPhone), 401);
		assert.deepEqual(alice.data.push.map((x) => x.endpoint), ["https://push.example/desk"], "the phone's push subscription went with it");
		assert.deepEqual(desk.inbox.findLast((m) => m.t === "push-devices")?.list.map((d) => d.device), ["Firefox on Linux"]);
		assert.equal(r2.list.length, 2);

		// Sign out all others: only this one is left.
		const r3 = await ask(desk, { t: "session-signout", id: "others" });
		assert.equal(r3.removed, 1);
		assert.equal(await me(cWork), 401);
		assert.equal(await me(cDesk), 200);
		assert.deepEqual(r3.list.map((s) => s.current), [true]);

		// Signing out here ends this sign-in too.
		await fetch(`${base}/api/logout`, { method: "POST", headers: { cookie: cDesk } });
		await wait(150);
		assert.equal(await me(cDesk), 401);
		assert.equal(desk.closed, 4001);
	} finally {
		await server.close();
	}
});
