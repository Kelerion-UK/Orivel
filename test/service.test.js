// End-to-end: run `orivel start` as a child process with HTTPS, then drive it with the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import https from "node:https";
import crypto from "node:crypto";

const BIN = path.resolve("bin/orivel.js");

function makeCert(dir, name, cn) {
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "30",
		"-subj", `/CN=${cn}`, "-addext", `subjectAltName=DNS:${cn}`, "-keyout", path.join(dir, name + ".key"), "-out", path.join(dir, name + ".crt")], { stdio: "ignore" });
}
const fingerprint = (file) => new crypto.X509Certificate(fs.readFileSync(file)).fingerprint256;

function servedFingerprint(port) {
	return new Promise((resolve, reject) => {
		const s = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false, servername: "localhost" }, () => {
			resolve(s.getPeerX509Certificate().fingerprint256);
			s.end();
		});
		s.on("error", reject);
	});
}

function req(port, p, { method = "GET", body, cookie } = {}) {
	return new Promise((resolve, reject) => {
		const r = https.request({ host: "127.0.0.1", port, path: p, method, rejectUnauthorized: false, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) } }, (res) => {
			let data = "";
			res.on("data", (d) => (data += d));
			res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
		});
		r.on("error", reject);
		r.end(body);
	});
}

test("service: HTTPS with hot certificate reload, live user admin, SIGHUP and clean shutdown", { timeout: 60000 }, async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-svc-"));
	const tlsDir = path.join(home, "tls");
	fs.mkdirSync(tlsDir);
	makeCert(tlsDir, "a", "a.orivel.test");
	makeCert(tlsDir, "b", "b.orivel.test");
	fs.copyFileSync(path.join(tlsDir, "a.key"), path.join(tlsDir, "live.key"));
	fs.copyFileSync(path.join(tlsDir, "a.crt"), path.join(tlsDir, "live.crt"));
	const defaults = JSON.parse(fs.readFileSync("defaults/config.json", "utf8"));
	fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ ...defaults, host: "127.0.0.1", port: 0, https: { key: "tls/live.key", cert: "tls/live.crt" } }));
	const env = { ...process.env, ORIVEL_HOME: home };
	const cli = (...a) => execFileSync(process.execPath, [BIN, ...a], { env: { ...env, ORIVEL_PASSWORD: "hunter22" }, encoding: "utf8" });

	const child = spawn(process.execPath, [BIN, "start"], { env, stdio: ["ignore", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.stderr.on("data", (d) => (out += d));
	const port = await new Promise((resolve, reject) => {
		const t = setTimeout(() => reject(new Error("server did not start: " + out)), 15000);
		const check = () => {
			const m = /listening on https:\/\/[^:]+:(\d+)/.exec(out);
			if (m) {
				clearTimeout(t);
				resolve(parseInt(m[1], 10));
			} else setTimeout(check, 50);
		};
		check();
	});
	try {
		// A second instance is refused
		assert.throws(() => execFileSync(process.execPath, [BIN, "start"], { env, stdio: "pipe" }), (e) => /already running/.test(e.stderr));

		assert.equal(await servedFingerprint(port), fingerprint(path.join(tlsDir, "a.crt")));

		// Users, live
		assert.match(cli("add", "alice"), /is live/);
		assert.match(cli("list"), /alice/);
		const login = await req(port, "/api/login", { method: "POST", body: JSON.stringify({ username: "alice", password: "hunter22" }) });
		assert.equal(login.status, 200);
		assert.match(login.headers["strict-transport-security"], /max-age/);
		const cookie = login.headers["set-cookie"][0].split(";")[0];
		assert.equal((await req(port, "/api/me", { cookie })).status, 200);

		const status = cli("status");
		assert.match(status, /running/);
		assert.match(status, /a\.orivel\.test/);

		// Swap the certificate files and reload — new cert served without restarting
		fs.copyFileSync(path.join(tlsDir, "b.key"), path.join(tlsDir, "live.key"));
		fs.copyFileSync(path.join(tlsDir, "b.crt"), path.join(tlsDir, "live.crt"));
		assert.match(cli("reload"), /certificate reloaded: b\.orivel\.test/);
		assert.equal(await servedFingerprint(port), fingerprint(path.join(tlsDir, "b.crt")));

		// A broken cert on reload keeps the old one serving
		fs.writeFileSync(path.join(tlsDir, "live.crt"), "garbage");
		assert.match(cli("reload"), /TLS: could not load certificate/);
		assert.equal(await servedFingerprint(port), fingerprint(path.join(tlsDir, "b.crt")));

		// SIGHUP does the same as `orivel reload`
		fs.copyFileSync(path.join(tlsDir, "a.crt"), path.join(tlsDir, "live.crt"));
		fs.copyFileSync(path.join(tlsDir, "a.key"), path.join(tlsDir, "live.key"));
		child.kill("SIGHUP");
		await new Promise((r) => setTimeout(r, 500));
		assert.equal(await servedFingerprint(port), fingerprint(path.join(tlsDir, "a.crt")));

		// Password change signs the user out everywhere
		cli("passwd", "alice");
		assert.equal((await req(port, "/api/me", { cookie })).status, 401);

		// Delete
		assert.match(cli("del", "alice", "--yes", "--purge"), /removed/);
		assert.doesNotMatch(cli("list"), /alice/);
		assert.equal((await req(port, "/api/login", { method: "POST", body: JSON.stringify({ username: "alice", password: "hunter22" }) })).status, 401);
	} finally {
		child.kill("SIGTERM");
		const code = await new Promise((r) => child.on("exit", r));
		assert.equal(code, 0);
		assert.ok(!fs.existsSync(path.join(home, "orivel.sock")), "control socket removed on shutdown");
	}
	// Offline admin works too
	assert.match(cli("add", "bob"), /service not running/);
	assert.match(cli("list"), /bob/);
	assert.throws(() => execFileSync(process.execPath, [BIN, "status"], { env, encoding: "utf8" }), (e) => e.status === 3 && /not running/.test(e.stdout));
});

test("HTTP listener redirects to HTTPS and answers ACME challenges", async () => {
	const { TlsManager } = await import("../server/tls.js");
	const fake = { home: os.tmpdir(), config: { host: "127.0.0.1", port: 8443, https: { acme: { enabled: true, domains: ["irc.example.test"] }, redirectHttp: { enabled: true, port: 0 } } } };
	const t = new TlsManager(fake);
	await t.startRedirect();
	const port = t.redirectServer.address().port;
	t.challenges.set("tok123", "tok123.thumb");
	let r = await fetch(`http://127.0.0.1:${port}/.well-known/acme-challenge/tok123`);
	assert.equal(await r.text(), "tok123.thumb");
	const res = await new Promise((resolve) => (await_http(port, resolve)));
	assert.equal(res.statusCode, 301);
	assert.equal(res.headers.location, "https://irc.example.test:8443/some/path?x=1");
	await t.close();
});

function await_http(port, cb) {
	import("node:http").then(({ default: http }) => {
		http.get({ host: "127.0.0.1", port, path: "/some/path?x=1", headers: { host: "irc.example.test" }, agent: false }, (res) => {
			res.resume();
			cb(res);
		});
	});
}
