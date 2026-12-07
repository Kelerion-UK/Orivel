// Hot updates: a running server moves onto a new release without dropping its IRC connection.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MockIrcd } from "./mock-ircd.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

function makeRelease(dir, version, patch = () => {}) {
	fs.mkdirSync(dir, { recursive: true });
	for (const d of ["server", "bin", "defaults"]) fs.cpSync(path.join(REPO, d), path.join(dir, d), { recursive: true });
	for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
	fs.symlinkSync(path.join(REPO, "node_modules"), path.join(dir, "node_modules"));
	const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
	pkg.version = version;
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
	patch(dir);
	return dir;
}

async function startFrom(rel, ircdPort) {
	const { OrivelServer, loadConfig } = await import(pathToFileURL(path.join(rel, "server", "index.js")).href);
	const { UserSession } = await import(pathToFileURL(path.join(rel, "server", "session.js")).href);
	const { hashPassword } = await import(pathToFileURL(path.join(rel, "server", "auth.js")).href);
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hot-home-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "net1", name: "Mock", host: "127.0.0.1", port: ircdPort, tls: false, nick: "Kestrel", autojoin: ["#orivel"] }];
	fs.writeFileSync(file, JSON.stringify(data));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false };
	const server = new OrivelServer(config);
	await server.listen();
	return { server, home };
}

test("hot update keeps the IRC socket, runs the new code, and rolls back a broken release", async () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hot-"));
	const A = makeRelease(path.join(base, "A"), "1.0.0");
	const B = makeRelease(path.join(base, "B"), "1.0.1", (dir) => {
		// The new release: a changed command reply, observable from IRC.
		const f = path.join(dir, "server", "network.js");
		fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("	hotAttach() {", "	hotMarker() {\n		return \"B\";\n	}\n\n	hotAttach() {"));
		const c = path.join(dir, "server", "irc", "connection.js");
		// Every incoming line is counted by the new code, so we can prove the live socket now runs it.
		fs.writeFileSync(c, fs.readFileSync(c, "utf8").replace("	onData(chunk) {\n", "	onData(chunk) {\n		this.bLines = (this.bLines || 0) + 1;\n"));
	});
	const C = makeRelease(path.join(base, "C"), "1.0.2", (dir) => {
		// A broken release: its health check fails after the swap.
		const f = path.join(dir, "server", "index.js");
		fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace('if (p === "/api/health") return json(res, 200, { ok: true });', 'if (p === "/api/health") return json(res, 503, { ok: false });'));
	});

	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const { server, home } = await startFrom(A, port);
	try {
		await ircd.waitFor((m) => m.command === "JOIN", 4000);
		await wait(300);
		const net = server.sessions.get("alice").networks.get("net1");
		const sock = net.conn.socket;
		const connections = ircd.clients.size;
		assert.equal(connections, 1);

		const { request } = await import(pathToFileURL(path.join(A, "server", "control.js")).href);
		const r = await request(home, { cmd: "hotload", dir: B }, 20000);
		assert.equal(r.applied, true, JSON.stringify(r));
		assert.equal(r.from, "1.0.0");
		assert.equal(r.to, "1.0.1");
		assert.equal(server.status().version, "1.0.1");
		assert.equal(net.hotMarker(), "B", "network runs the new code");
		assert.equal(net.conn.socket, sock, "same IRC socket");
		assert.ok(!sock.destroyed);
		assert.equal(ircd.clients.size, 1, "no reconnect");
		assert.ok(!ircd.received.some((m) => m.command === "QUIT"), "no QUIT sent");

		// Traffic on the old socket is handled by B's code and still reaches the user.
		ircd.send(":alice!a@h PRIVMSG #orivel :after the update");
		await wait(300);
		assert.ok(net.conn.bLines >= 1, "socket data goes through the new onData");
		const stored = server.store.before("alice", "net1", net.fold("#orivel"), Date.now() + 1000, 10);
		assert.ok(stored.some((m) => m.text === "after the update"));
		// And outgoing still works (the control socket is now B's, too).
		const { handleCommand } = await import(pathToFileURL(path.join(B, "server", "commands.js")).href);
		handleCommand(net, net.getBuffer("#orivel"), "/msg #orivel hello from B", {});
		await ircd.waitFor((m) => m.command === "PRIVMSG" && m.params[1] === "hello from B");

		// A broken release is rolled back and B keeps running.
		await assert.rejects(request(home, { cmd: "hotload", dir: C }, 20000), /rolled back.*health/);
		assert.equal(server.status().version, "1.0.1");
		assert.equal(net.hotMarker(), "B");
		assert.equal(net.conn.socket, sock);
		ircd.send(":alice!a@h PRIVMSG #orivel :after the rollback");
		await wait(300);
		assert.ok(server.store.before("alice", "net1", net.fold("#orivel"), Date.now() + 1000, 10).some((m) => m.text === "after the rollback"));
		const res = await fetch(`http://127.0.0.1:${server.http.address().port}/api/health`);
		assert.equal(res.status, 200, "web server back on B's code");
		assert.equal(ircd.clients.size, 1);
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("a release from an incompatible hot-update ABI asks for a restart instead", async () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hot2-"));
	const A = makeRelease(path.join(base, "A"), "1.0.0");
	const D = makeRelease(path.join(base, "D"), "2.0.0", (dir) => {
		const f = path.join(dir, "server", "hot.js");
		fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("export const ADOPTS_FROM = [1];", "export const ADOPTS_FROM = [2];"));
	});
	const ircd = new MockIrcd();
	const port = await ircd.listen();
	const { server, home } = await startFrom(A, port);
	try {
		const { request } = await import(pathToFileURL(path.join(A, "server", "control.js")).href);
		const r = await request(home, { cmd: "hotload", dir: D }, 20000);
		assert.equal(r.applied, false);
		assert.match(r.needsRestart, /restart is needed/);
		assert.equal(server.status().version, "1.0.0");
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("fallback servers: a dropped connection moves to the next server quickly", async () => {
	const { IrcConnection } = await import("../server/irc/connection.js");
	const a = new MockIrcd();
	const b = new MockIrcd();
	const pa = await a.listen();
	const pb = await b.listen();
	const conn = new IrcConnection({ host: "127.0.0.1", port: pa, tls: false, nick: "k", servers: [{ host: "127.0.0.1", port: pb, tls: false }] });
	try {
		conn.connect();
		await a.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 3000);
		await wait(200);
		assert.ok(conn.registered);
		const t0 = Date.now();
		for (const c of a.clients) c.destroy(); // irc1 restarts
		await b.waitFor((m) => m.command === "NICK", 4000);
		assert.ok(Date.now() - t0 < 3500, "reconnected to the fallback within a few seconds");
	} finally {
		conn.quit();
		await a.close();
		await b.close();
	}
});

test("release signatures", async () => {
	const up = await import("../server/updater.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sig-"));
	const key = path.join(dir, "k.pem");
	const pub = up.generateKey(key);
	const zip = path.join(dir, "r.zip");
	fs.writeFileSync(zip, "release bytes");
	up.signFile(zip, key);
	const sig = fs.readFileSync(zip + ".sig", "utf8");
	assert.ok(up.verifyFile(zip, sig, [pub]));
	fs.writeFileSync(zip, "tampered bytes");
	assert.ok(!up.verifyFile(zip, sig, [pub]));
	const other = up.generateKey(path.join(dir, "k2.pem"));
	fs.writeFileSync(zip, "release bytes");
	assert.ok(!up.verifyFile(zip, sig, [other]), "a different key doesn't verify");
});

test("security floor flags old Node and ws", async () => {
	const { FLOOR, cmp, securityReport } = await import("../server/security.js");
	assert.ok(cmp("8.20.0", FLOOR.packages.ws.min) < 0);
	assert.ok(cmp("22.23.4", FLOOR.node[22]) < 0);
	const r = await securityReport({ online: false });
	assert.ok(r.checked.packages.ws?.length, "found installed ws");
	assert.ok(!r.findings.some((f) => f.severity === "high"), JSON.stringify(r.findings));
});
