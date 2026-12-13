import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword, verifyPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";
import { isPrivateAddress } from "../server/util.js";
import { sanitizeCSS, themeToCSS, BUILTIN_THEMES } from "../client/src/lib/themes.js";

test("password hashing", () => {
	const h = hashPassword("correct horse");
	assert.ok(verifyPassword("correct horse", h));
	assert.ok(!verifyPassword("wrong", h));
});

test("SSRF guard recognises private ranges", () => {
	for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.16.5.5", "169.254.1.1", "::1", "fd00::1", "::ffff:10.0.0.1", "100.64.0.1"]) assert.ok(isPrivateAddress(ip), ip);
	for (const ip of ["1.1.1.1", "8.8.8.8", "2606:4700::1111"]) assert.ok(!isPrivateAddress(ip), ip);
});

test("theme CSS sanitising and generation", () => {
	const css = sanitizeCSS("@import url(https://evil/x.css); .a{background:url('https://track.me/p.gif')} .b{background:url(data:image/png;base64,AAA)}");
	assert.ok(!css.includes("evil"));
	assert.ok(!css.includes("track.me"));
	assert.ok(css.includes("data:image/png"));
	for (const t of BUILTIN_THEMES) assert.match(themeToCSS(t), /--accent: /);
});

test("HTTP login + websocket init", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-srv-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	UserSession.create(path.join(home, "users"), "tester", hashPassword("s3cret!"));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	try {
		let r = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "tester", password: "nope" }) });
		assert.equal(r.status, 401);
		r = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "tester", password: "s3cret!" }) });
		assert.equal(r.status, 200);
		const cookie = r.headers.get("set-cookie").split(";")[0];
		assert.match(cookie, /^orivel_token=/);
		r = await fetch(base + "/api/me", { headers: { cookie } });
		assert.deepEqual(await r.json(), { user: "tester", title: null, name: "Orivel" });
		// Cross-origin websocket is refused
		await assert.rejects(
			new Promise((res, rej) => {
				const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: "https://evil.example" } });
				ws.on("open", res);
				ws.on("error", rej);
			}),
		);
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
		const init = await new Promise((res) => ws.on("message", (d) => res(JSON.parse(d))));
		assert.equal(init.t, "init");
		assert.equal(init.user, "tester");
		assert.ok(init.commands.join);
		// Upload requires auth and stores the file
		r = await fetch(base + "/api/upload", { method: "POST", headers: { cookie, "x-filename": "hello.txt" }, body: "hi" });
		const up = await r.json();
		assert.ok(up.path.startsWith("/uploads/"));
		r = await fetch(base + up.path);
		assert.equal(await r.text(), "hi");
		assert.equal(r.headers.get("content-security-policy").includes("sandbox"), true);
		assert.equal(init.server.uploadMaxMB, server.config.uploads.maxSizeMB || 25);
		// Too big: a plain message the page can show, not a dropped connection
		server.config.uploads.maxSizeMB = 1;
		r = await fetch(base + "/api/upload", { method: "POST", headers: { cookie, "x-filename": "big.mp4" }, body: Buffer.alloc(2 * 1024 * 1024) });
		assert.equal(r.status, 413);
		assert.match((await r.json()).error, /1 MB limit/);
		ws.close();
	} finally {
		await server.close();
	}
});

test("custom themes are saved per theme and survive stale settings saves", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-theme-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	UserSession.create(path.join(home, "users"), "tester", hashPassword("s3cret!"));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	try {
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "tester", password: "s3cret!" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		const open = async () => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
			const msgs = [];
			ws.on("message", (d) => msgs.push(JSON.parse(d)));
			await new Promise((res) => ws.on("open", res));
			await new Promise((res) => setTimeout(res, 100));
			return { ws, msgs, send: (o) => ws.send(JSON.stringify(o)) };
		};
		const a = await open();
		const b = await open(); // a "device" that still has old preferences
		a.send({ t: "theme-save", theme: { id: "custom-x", name: "X", dark: true, colors: { bg: "#000000" } }, reqId: "1" });
		await new Promise((res) => setTimeout(res, 150));
		assert.ok(b.msgs.some((m) => m.t === "settings" && m.settings.client.customThemes?.some((t) => t.id === "custom-x")), "other device told live");
		// stale device saves its preferences (with no themes in them)
		b.send({ t: "settings", settings: { client: { layout: "classic", customThemes: [] } } });
		await new Promise((res) => setTimeout(res, 150));
		const saved = JSON.parse(fs.readFileSync(path.join(home, "users", "tester.json"), "utf8")).settings.client;
		assert.equal(saved.layout, "classic");
		assert.deepEqual(saved.customThemes.map((t) => t.id), ["custom-x"], "theme not wiped by a stale save");
		a.send({ t: "theme-delete", id: "custom-x" });
		await new Promise((res) => setTimeout(res, 150));
		assert.equal(JSON.parse(fs.readFileSync(path.join(home, "users", "tester.json"), "utf8")).settings.client.customThemes.length, 0);
		a.ws.close();
		b.ws.close();
	} finally {
		await server.close();
	}
});

test("SSRF: IPv4 hidden in IPv6 and names resolving to private addresses are refused", async () => {
	const { safeFetch } = await import("../server/util.js");
	for (const ip of ["::ffff:7f00:1", "0:0:0:0:0:ffff:a9fe:a9fe", "64:ff9b::a00:1", "2002:c0a8:101::1", "::127.0.0.1", "2001:db8::1"]) assert.ok(isPrivateAddress(ip), ip);
	for (const ip of ["64:ff9b::808:808", "2a00:1450:4009:81f::200e"]) assert.ok(!isPrivateAddress(ip), ip);
	const http = await import("node:http");
	const srv = http.createServer((q, r) => r.end("secret")).listen(0, "127.0.0.1");
	await new Promise((r) => srv.once("listening", r));
	const port = srv.address().port;
	try {
		for (const u of [`http://[::ffff:7f00:1]:${port}/`, `http://localhost:${port}/`, `http://127.1:${port}/`, `http://2130706433:${port}/`]) {
			await assert.rejects(safeFetch(u), /private|ECONNREFUSED|ENOTFOUND|Invalid/, u);
		}
		const ok = await safeFetch(`http://127.0.0.1:${port}/`, { allowPrivate: true });
		assert.equal(ok.body.toString(), "secret");
	} finally {
		srv.close();
	}
});
