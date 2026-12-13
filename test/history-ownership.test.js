// History rows are keyed by username: a deleted account's rows (kept without --purge) must not reach a new
// account that is given the same name.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));

test("a new account with a deleted account's name doesn't see its history in search, mentions or links", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-reuse-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("old-alice-pw"));
	let server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
	let ws;
	try {
		await server.listen();
		const t = Date.now() - 60_000;
		server.store.insert("alice", "oldnet", "#private", { id: "m1", time: t, type: "message", nick: "bob", text: "the secret plan https://example.com/x", highlight: true });
		server.store.insert("alice", "oldnet", "bob", { id: "m2", time: t + 1, type: "message", nick: "bob", text: "a private secret", highlight: false });
		server.removeUser("alice"); // `orivel del alice`: history kept
		await server.close();
		UserSession.create(path.join(home, "users"), "alice", hashPassword("new-alice-pw"));
		server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
		const { port } = await server.listen();
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "new-alice-pw" }) });
		ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: r.headers.get("set-cookie").split(";")[0] } });
		const got = [];
		ws.on("message", (d) => got.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await tick();
		ws.send(JSON.stringify({ t: "network-add", reqId: "a", config: { name: "mine", host: "irc.invalid", port: 6697, nick: "alice" } }));
		await tick(500);
		const netId = got.find((m) => m.t === "network")?.network?.id;
		assert.ok(netId);
		server.store.insert("alice", netId, "#mine", { id: "m3", time: t + 2, type: "message", nick: "carol", text: "my own secret https://example.com/y", highlight: true });
		for (const q of [{ t: "search", query: "secret" }, { t: "mentions" }, { t: "links" }]) ws.send(JSON.stringify({ ...q, reqId: q.t }));
		await tick(500);
		for (const kind of ["search", "mentions", "links"]) {
			const texts = got.find((m) => m.t === kind)?.results?.map((x) => x.msg?.text);
			assert.deepEqual(texts, ["my own secret https://example.com/y"], kind);
		}
	} finally {
		ws?.close();
		await server.close().catch(() => {});
		fs.rmSync(home, { recursive: true, force: true });
	}
});
