// A network's log folder is a single folder name inside the user's own logs, however it is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { TextLogWriter, cleanName } from "../server/textlog.js";

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));

test("cleanName never gives a name that leaves the folder", () => {
	for (const bad of ["..", ".", " ..", " .. ", "\t..", "../x", "..\\x", "/etc", "a/../../b", "", "   "]) {
		const n = cleanName(bad);
		assert.ok(!n.includes("/") && !n.includes("\\") && !n.startsWith(".") && n.trim() === n && n.length > 0, `${JSON.stringify(bad)} -> ${JSON.stringify(n)}`);
	}
	assert.equal(cleanName("Libera"), "Libera");
	assert.equal(cleanName(cleanName(" ..x")), cleanName(" ..x"));
	const tl = new TextLogWriter(path.join(os.tmpdir(), "orivel-logs-x"));
	clearInterval(tl.timer);
	for (const bad of ["../../users", "..", " ..", "/etc"]) assert.equal(path.dirname(tl.dirFor("alice", bad)), path.join(tl.root, "alice"), bad);
});

test("network-add with a ../ log folder, then a rename, touches nothing outside the user's logs", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-logfolder-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("alice-pw-1"));
	UserSession.create(path.join(home, "users"), "bob", hashPassword("bob-pw-1"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
	const { port } = await server.listen();
	fs.mkdirSync(path.join(home, "logs", "alice", "Libera"), { recursive: true });
	let ws, before;
	try {
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "alice-pw-1" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
		const got = [];
		ws.on("message", (d) => got.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await tick();
		before = fs.readdirSync(home).sort();
		ws.send(JSON.stringify({ t: "network-add", reqId: "a", config: { name: "n", host: "irc.invalid", port: 6697, nick: "alice", logFolder: "../../users" } }));
		await tick(500);
		const netId = got.find((m) => m.t === "network")?.network?.id;
		assert.ok(netId, "network was added");
		const saved = server.sessions.get("alice").networks.get(netId).config.logFolder;
		assert.ok(!saved.includes("/") && !saved.startsWith("."), `saved log folder ${JSON.stringify(saved)}`);
		ws.send(JSON.stringify({ t: "network-edit", netId, config: { logFolder: "grabbed" } }));
		await tick(500);
		assert.deepEqual(fs.readdirSync(home).sort(), before);
		assert.ok(fs.existsSync(path.join(home, "users", "bob.json")), "bob's account is still there");
		assert.ok(!fs.existsSync(path.join(home, "logs", "alice", "grabbed", "bob.json")));
	} finally {
		ws?.close();
		await server.close().catch(() => {});
		fs.rmSync(home, { recursive: true, force: true });
	}
});
