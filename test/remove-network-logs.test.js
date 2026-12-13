// "Remove <network> and delete its logs?" deletes its text-log folder too, and nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";

test("removing a network deletes its text-log folder, not another network's or another user's", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-rmnet-"));
	loadConfig(home);
	for (const u of ["alice", "bob"]) UserSession.create(path.join(home, "users"), u, hashPassword("pw-" + u));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
	const ws = { send() {}, readyState: 1 };
	try {
		await server.listen();
		const add = async (u, name, logFolder) => {
			const s = server.sessions.get(u);
			const before = new Set(s.networks.keys());
			await s.onClientMessage(ws, { t: "network-add", config: { name, host: "irc.invalid", port: 6697, nick: u, ...(logFolder ? { logFolder } : {}) } });
			const net = [...s.networks.values()].find((n) => !before.has(n.id));
			net.disconnect();
			s.textLog(net, "#chan", { time: Date.now(), type: "message", nick: "z", text: `${u} on ${name}` });
			return net;
		};
		const a = await add("alice", "Libera");
		const b = await add("alice", "OFTC");
		const c = await add("alice", "OFTC two", b.config.logFolder); // logs into the same folder as OFTC
		await add("bob", "Libera");
		await new Promise((r) => setTimeout(r, 100));
		server.textlog.closeAll();
		const dir = (u, f) => path.join(home, "logs", u, f);
		assert.ok(fs.existsSync(dir("alice", "Libera")) && fs.existsSync(dir("alice", "OFTC")) && fs.existsSync(dir("bob", "Libera")));
		const s = server.sessions.get("alice");
		await s.onClientMessage(ws, { t: "network-remove", netId: a.id });
		assert.ok(!s.networks.has(a.id));
		assert.ok(!fs.existsSync(dir("alice", "Libera")), "the removed network's text logs are gone");
		assert.ok(fs.existsSync(dir("bob", "Libera")), "another user's folder of the same name stays");
		assert.ok(fs.existsSync(dir("alice", "OFTC")), "another network's folder stays");
		await s.onClientMessage(ws, { t: "network-remove", netId: c.id });
		assert.ok(fs.existsSync(path.join(dir("alice", "OFTC"), "#chan.log")), "a folder another network still logs to stays");
		await s.onClientMessage(ws, { t: "network-remove", netId: b.id });
		assert.ok(!fs.existsSync(dir("alice", "OFTC")), "and goes with the last network that used it");
	} finally {
		await server.close().catch(() => {});
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("a connected network: what arrives after removal (the socket's close) isn't logged or stored", async () => {
	const { MockIrcd } = await import("./mock-ircd.js");
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-rmnet2-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", allowPrivateServers: true });
	const ws = { send() {}, readyState: 1 };
	try {
		await server.listen();
		const s = server.sessions.get("alice");
		await s.onClientMessage(ws, { t: "network-add", config: { name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "alice" } });
		const net = [...s.networks.values()][0];
		for (let i = 0; i < 50 && !net.conn?.registered; i++) await new Promise((r) => setTimeout(r, 100));
		assert.ok(net.conn?.registered, "connected to the mock server");
		await new Promise((r) => setTimeout(r, 200));
		const folder = path.join(home, "logs", "alice", net.config.logFolder);
		assert.ok(fs.existsSync(folder), "the connection was logged");
		await s.onClientMessage(ws, { t: "network-remove", netId: net.id });
		await new Promise((r) => setTimeout(r, 1600)); // Orivel closes the socket 1 s after its QUIT
		assert.ok(!fs.existsSync(folder), "not recreated by the late \"Disconnected.\"");
		assert.deepEqual(server.store.bufferKeys("alice", net.id), [], "no rows for the removed network");
	} finally {
		await server.close().catch(() => {});
		ircd.close();
		fs.rmSync(home, { recursive: true, force: true });
	}
});
