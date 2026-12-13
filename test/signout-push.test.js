// Push subscriptions belong to the sign-in that made them: signing a device out by any route
// (admin logout, password change, the 21st sign-in dropping the oldest, the CLI while the server
// was off) stops its message previews too, not only "sign out this device".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";

const sub = (name, token) => ({ endpoint: `https://push.example.invalid/${name}`, keys: { p256dh: "x", auth: "y" }, device: name, added: 1, ...(token ? { token } : {}) });
const endpoints = (s) => s.data.push.map((x) => x.device).sort();

async function start(tokens, push) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-signout-push-"));
	const home = path.join(dir, "home");
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.tokens = tokens.map((hash, i) => ({ hash, created: Date.now() - (tokens.length - i) * 1000 }));
	data.push = push;
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	return { server, port, s: server.sessions.get("alice") };
}

test("admin sign-out and password change remove the signed-out devices' push subscriptions", async () => {
	const { server, s } = await start(["t1", "t2"], [sub("phone", "t1"), sub("laptop", "t2"), sub("old")]);
	try {
		server.setPassword("alice", hashPassword("pw2"), { keepSessions: true });
		assert.deepEqual(endpoints(s), ["laptop", "old", "phone"], "keeping sessions keeps their pushes");
		server.setPassword("alice", hashPassword("pw3"));
		assert.deepEqual(endpoints(s), ["old"], "subscriptions from before tokens were recorded stay");
		s.data.tokens = [{ hash: "t3", created: Date.now() }];
		s.data.push.push(sub("tablet", "t3"));
		server.revokeSessions("alice");
		assert.deepEqual(endpoints(s), ["old"]);
		assert.deepEqual(JSON.parse(fs.readFileSync(s.file, "utf8")).push.map((x) => x.device), ["old"], "and saved");
	} finally {
		await server.close();
	}
});

test("the 21st sign-in ends the oldest sign-in: its windows and its push subscription", async () => {
	const tokens = Array.from({ length: 20 }, (_, i) => "h" + i);
	const { server, port, s } = await start(tokens, [sub("oldest", "h0"), sub("newer", "h1")]);
	try {
		const oldWindow = { tokenHash: "h0", readyState: 1, send() {}, close(code) { this.closed = code; } };
		s.sockets.add(oldWindow);
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
		assert.equal(r.status, 200);
		assert.ok(!s.data.tokens.some((t) => t.hash === "h0"), "oldest sign-in dropped");
		assert.equal(oldWindow.closed, 4001, "and its open window is signed out too");
		s.sockets.delete(oldWindow);
		assert.deepEqual(endpoints(s), ["newer"]);
	} finally {
		await server.close();
	}
});

test("sign-ins removed while the server was off don't get pushes", async () => {
	const { server, s } = await start(["t1"], [sub("phone", "t1"), sub("laptop", "gone")]);
	try {
		// What `orivel logout` writes when it can't reach the service, picked up at startup
		assert.deepEqual(endpoints(s), ["laptop", "phone"]);
		await server.push(s, { type: "test" }, { only: "https://push.example.invalid/none" });
		assert.deepEqual(endpoints(s), ["phone"], "checked before anything is sent");
	} finally {
		await server.close();
	}
});
