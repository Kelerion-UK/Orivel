// Connection lifecycle fixes from the state-machine audit: STS on a fallback server, back-off that
// resets only at registration, the delayed reconnect after a settings edit, and channel state when a
// live connection is replaced.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { IrcConnection } from "../server/irc/connection.js";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => {
	for (const end = Date.now() + ms; Date.now() < end; await wait(40)) if (await fn()) return true;
	return false;
};
const counted = (srv) => {
	let n = 0;
	srv.on("connection", () => n++);
	return () => n;
};

test("STS on a plaintext fallback server upgrades that server, instead of looping in plain text", async () => {
	const tlsTarget = net.createServer((s) => s.destroy()); // stands in for the TLS port; counts the attempt
	await new Promise((r) => tlsTarget.listen(0, "127.0.0.1", r));
	const tlsHits = counted(tlsTarget);
	const fallback = new MockIrcd({ caps: `message-tags sts=port=${tlsTarget.address().port}` });
	const fbPort = await fallback.listen();
	const fbHits = counted(fallback.server);
	const c = new IrcConnection({ host: "127.0.0.1", port: 1, tls: false, nick: "K", servers: [{ host: "127.0.0.1", port: fbPort, tls: false }] });
	c.on("error", () => {});
	c.serverIndex = 1; // on the fallback
	try {
		c.connect();
		assert.ok(await until(() => tlsHits() >= 1, 3000), "went to the STS port");
		await wait(300);
		assert.equal(fbHits(), 1, "the plaintext fallback was used once, not in a loop");
		assert.deepEqual([c.opts.servers[0].port, c.opts.servers[0].tls], [tlsTarget.address().port, true], "the fallback entry now says TLS");
		assert.deepEqual([c.opts.port, c.opts.tls], [1, false], "the primary is untouched");
	} finally {
		c.quit();
		c.socket?.destroy();
		await fallback.close();
		tlsTarget.close();
	}
});

test("STS upgrade picks the right entry when the primary is the current server", () => {
	const c = new IrcConnection({ host: "a", port: 6667, tls: false, servers: [{ host: "b", port: 6667, tls: false }] });
	c.upgradeCurrentServer(6697);
	assert.deepEqual([c.currentServer().host, c.currentServer().port, c.currentServer().tls], ["a", 6697, true]);
	c.serverIndex = 1;
	assert.deepEqual([c.currentServer().host, c.currentServer().tls], ["b", false], "the fallback is untouched");
});

test("back-off keeps growing while a server drops us before registration", async () => {
	const dropper = net.createServer((s) => s.destroy());
	await new Promise((r) => dropper.listen(0, "127.0.0.1", r));
	const c = new IrcConnection({ host: "127.0.0.1", port: dropper.address().port, tls: false, nick: "K" });
	c.on("error", () => {});
	const attempts = [];
	c.on("reconnecting", ({ attempt, delay }) => attempts.push([attempt, delay]));
	try {
		c.connect();
		assert.ok(await until(() => attempts.length >= 2, 6000), "two retries");
		assert.deepEqual(attempts.map(([a]) => a).slice(0, 2), [1, 2], "the second retry waits longer");
		assert.ok(attempts[1][1] > 2600, `second delay ${attempts[1][1]} ms`);
	} finally {
		c.quit();
		c.socket?.destroy();
		dropper.close();
	}
});

async function setup() {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const hits = counted(ircd.server);
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-lifecycle-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel", autoconnect: true }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
	await wait(200);
	const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: r.headers.get("set-cookie").split(";")[0] } });
	await new Promise((res) => ws.on("open", res));
	await wait(200);
	return { server, ircd, hits, ws, s: server.sessions.get("alice"), stop: async () => (ws.close(), await server.close(), await ircd.close()) };
}

test("removing a network right after editing it doesn't bring its connection back", async () => {
	const t = await setup();
	try {
		assert.equal(t.hits(), 1);
		t.ws.send(JSON.stringify({ t: "network-edit", netId: "n1", config: { nick: "Kel2" }, reconnect: true }));
		t.ws.send(JSON.stringify({ t: "network-remove", netId: "n1" }));
		await wait(1200);
		assert.equal(t.hits(), 1, "no new connection for the removed network");
		assert.equal(t.s.networks.size, 0);
	} finally {
		await t.stop();
	}
});

test("disconnecting right after an edit stays disconnected", async () => {
	const t = await setup();
	try {
		t.ws.send(JSON.stringify({ t: "network-edit", netId: "n1", config: { nick: "Kel2" }, reconnect: true }));
		t.ws.send(JSON.stringify({ t: "network-disconnect", netId: "n1" }));
		await wait(1200);
		assert.equal(t.hits(), 1);
		assert.equal(t.s.networks.get("n1").status, "disconnected");
	} finally {
		await t.stop();
	}
});

test("replacing a live connection marks its channels left until the new one rejoins", async () => {
	const t = await setup();
	try {
		t.ircd.send(":Kel!k@h JOIN #help");
		t.ircd.send(":mock.server 353 Kel = #help :Kel bob");
		t.ircd.send(":mock.server 366 Kel #help :End of NAMES");
		const n = t.s.networks.get("n1");
		assert.ok(await until(() => n.getBuffer("#help")?.joined && n.getBuffer("#help").members.size === 2));
		n.connect(); // e.g. "Connect" from the menu while the old connection was still up
		const b = n.getBuffer("#help");
		assert.equal(b.joined, false);
		assert.equal(b.members.size, 0);
	} finally {
		await t.stop();
	}
});
