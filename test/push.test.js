// Web Push: subscribe, get a DM while no tab is visible, the push service receives an
// encrypted payload the device can decrypt; visible tabs suppress it; dead subscriptions go.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { decryptPayload, checkEndpoint } from "../server/push.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

function selfSigned(dir) {
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
	return { key: fs.readFileSync(path.join(dir, "k.pem")), cert: fs.readFileSync(path.join(dir, "c.pem")) };
}

test("push endpoints must be public https", async () => {
	await assert.rejects(checkEndpoint("http://fcm.googleapis.com/x"), /https/);
	await assert.rejects(checkEndpoint("https://127.0.0.1/x"), /private/);
	await assert.rejects(checkEndpoint("https://[::1]/x"), /private/);
	await assert.rejects(checkEndpoint("https://10.0.0.5/x"), /private/);
});

test("DMs are pushed (encrypted) only when no tab is visible", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-push-"));
	const tls = selfSigned(dir);
	const got = [];
	let status = 201;
	const pushSvc = https.createServer(tls, (req, res) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			got.push({ headers: req.headers, body: Buffer.concat(chunks), path: req.url });
			res.writeHead(status);
			res.end();
		});
	});
	await new Promise((r) => pushSvc.listen(0, "127.0.0.1", r));
	const endpoint = `https://127.0.0.1:${pushSvc.address().port}/push/abc`;

	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = path.join(dir, "home");
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel" }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, push: { allowPrivate: true }, publicUrl: "https://irc.example.org" });
	server.pushCA = tls.cert;
	server.pushSilentOk = () => true; // the local test service stands in for Firefox's (pushes that show nothing are allowed)
	const { port } = await server.listen();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
		await wait(300);
		const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
		const inbox = [];
		ws.on("message", (d) => inbox.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await wait(200);
		const init = inbox.find((m) => m.t === "init");
		assert.ok(init.server.vapidPublicKey, "server offers a VAPID key");

		// The "browser": a P-256 key pair + auth secret, as PushManager would make.
		const ua = crypto.createECDH("prime256v1");
		ua.generateKeys();
		const auth = crypto.randomBytes(16);
		ws.send(JSON.stringify({ t: "push-subscribe", reqId: 1, sub: { endpoint, keys: { p256dh: ua.getPublicKey("base64url"), auth: auth.toString("base64url") } }, device: "Test on Linux" }));
		await wait(200);
		assert.ok(inbox.find((m) => m.reqId === 1)?.ok, JSON.stringify(inbox.find((m) => m.reqId === 1)));
		assert.deepEqual(inbox.findLast((m) => m.t === "push-devices")?.list.map((d) => d.device), ["Test on Linux"], "every window learns of the new device");

		// Tab visible and in use (browsers report this on connect): no push.
		ws.send(JSON.stringify({ t: "visibility", hidden: false, focused: true }));
		await wait(100);
		ircd.send(":alice!a@h PRIVMSG Kel :are you there?");
		await wait(400);
		assert.equal(got.length, 0, "a visible tab shows its own notification");

		// While that window is in use, other devices get a *silent* push after a moment,
		// unless it's read there first.
		process.env.ORIVEL_QUIET_PUSH_MS = "300";
		ircd.send(":gail!g@h PRIVMSG Kel :quiet one");
		await wait(700);
		assert.equal(got.length, 1, "a silent push after the delay");
		const quiet = JSON.parse(decryptPayload(got[0].body, ua, auth));
		assert.deepEqual([quiet.title, quiet.silent], ["gail", true]);
		assert.equal(got[0].headers.urgency, "normal");
		ircd.send(":hugo!h@h PRIVMSG Kel :read me now");
		await wait(100);
		ws.send(JSON.stringify({ t: "markread", netId: "n1", bufId: "n1/hugo", time: Date.now() + 1000 }));
		await wait(600);
		assert.equal(got.length, 1, "nothing for hugo: read on the window in use before the delay ran out");
		got.length = 0;

		// The same window, silent for over 90s (a phone tab frozen while visible): no longer counts.
		for (const sock of server.sessions.get("alice").sockets) sock.seenAt -= 91_000;
		ircd.send(":frank!f@h PRIVMSG Kel :anyone?");
		await wait(600);
		assert.equal(got.length, 1, "a window not heard from lately doesn't block push");
		got.length = 0;

		// Sound is per device: with it off, this device's pushes come silently; back on, with sound.
		ws.send(JSON.stringify({ t: "push-sound", reqId: 7, endpoint, on: false }));
		await wait(150);
		assert.ok(inbox.find((m) => m.reqId === 7)?.ok);
		ircd.send(":ivy!i@h PRIVMSG Kel :shh");
		await wait(600);
		assert.equal(got.length, 1);
		assert.equal(JSON.parse(decryptPayload(got[0].body, ua, auth)).silent, true, "no sound on this device");
		ws.send(JSON.stringify({ t: "push-sound", reqId: 8, endpoint, on: true }));
		await wait(150);
		ircd.send(":jo!j@h PRIVMSG Kel :loud");
		await wait(600);
		assert.equal(got.length, 2);
		assert.equal(JSON.parse(decryptPayload(got[1].body, ua, auth)).silent, undefined, "sound back on");
		for (const b of ["ivy", "jo"]) ws.send(JSON.stringify({ t: "markread", netId: "n1", bufId: "n1/" + b, time: Date.now() + 1000 }));
		await wait(400);
		got.length = 0;

		// Visible but not focused (a desktop window left open in the background): pushed.
		ws.send(JSON.stringify({ t: "visibility", hidden: false, focused: false }));
		await wait(100);
		ircd.send(":erin!e@h PRIVMSG Kel :still there?");
		await wait(600);
		assert.equal(got.length, 1, "a background window doesn't stop the phone's push");
		got.length = 0;

		// Tab hidden (phone locked): pushed.
		ws.send(JSON.stringify({ t: "visibility", hidden: true }));
		await wait(100);
		ircd.send(":bob!b@h PRIVMSG Kel :ping \x02bold\x02 text");
		await wait(600);
		assert.equal(got.length, 1);
		const p = got[0];
		assert.equal(p.path, "/push/abc");
		assert.equal(p.headers["content-encoding"], "aes128gcm");
		assert.match(p.headers.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
		const claims = JSON.parse(Buffer.from(p.headers.authorization.split(".")[1], "base64url"));
		assert.equal(claims.sub, "https://irc.example.org");
		assert.ok(!p.body.includes(Buffer.from("ping")), "payload is encrypted");
		const payload = JSON.parse(decryptPayload(p.body, ua, auth));
		assert.equal(payload.title, "bob");
		assert.equal(payload.body, "ping bold text");
		assert.equal(payload.bufId, "n1/bob");
		assert.equal(payload.badge, 5, "app icon badge: alice's, gail's, frank's, erin's and bob's unread DMs");

		// Read on another device: a "read" push takes the notification down and updates the badge.
		const before = got.length;
		ws.send(JSON.stringify({ t: "markread", netId: "n1", bufId: "n1/bob", time: Date.now() + 1000 }));
		await wait(500);
		assert.equal(got.length, before + 1, "one read push");
		const read = JSON.parse(decryptPayload(got[before].body, ua, auth));
		assert.deepEqual([read.type, read.tag, read.badge], ["read", "n1/bob", 4]);
		assert.equal(got[before].headers.urgency, "normal");
		// Reading something that was never pushed (or reading bob again) sends nothing.
		ws.send(JSON.stringify({ t: "markread", netId: "n1", bufId: "n1/bob", time: Date.now() + 2000 }));
		ws.send(JSON.stringify({ t: "markread", netId: "n1", bufId: "n1/alice", time: Date.now() + 2000 }));
		await wait(500);
		assert.equal(got.length, before + 1, "no read push for unpushed or already-cleared conversations");
		got.splice(before, 1);

		// Channel chatter that doesn't mention us: nothing.
		ircd.send(":carol!c@h PRIVMSG #orivel :just chatting");
		await wait(300);
		assert.equal(got.length, 1);

		// The push service says the subscription is gone → it's forgotten.
		status = 410;
		ircd.send(":dave!d@h PRIVMSG Kel :hello?");
		await wait(600);
		assert.equal(got.length, 2);
		assert.equal(JSON.parse(decryptPayload(got[1].body, ua, auth)).badge, 4, "badge counts every unread DM (bob's was read)");
		assert.equal(server.sessions.get("alice").data.push.length, 0, "dead subscription removed");
		assert.deepEqual(inbox.findLast((m) => m.t === "push-devices")?.list, [], "and open windows are told, so that device's switch shows off");
		ws.close();
	} finally {
		await server.close();
		await ircd.close();
		pushSvc.close();
	}
});

test("pushes connect to the checked address (Node's lookup asks for all: true)", async () => {
	const { pinnedLookup } = await import("../server/push.js");
	const asked = [];
	const one = pinnedLookup("142.250.1.1", 4);
	one("x", { all: true }, (e, a) => asked.push(a));
	one("x", {}, (e, a, f) => asked.push([a, f]));
	assert.deepEqual(asked, [[{ address: "142.250.1.1", family: 4 }], ["142.250.1.1", 4]]);

	// A real HTTPS request by hostname, with Node's default connect options (the live failure)
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-push-pin-"));
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem"), "-days", "1", "-subj", "/CN=push.test", "-addext", "subjectAltName=DNS:push.test"], { stdio: "ignore" });
	const cert = fs.readFileSync(path.join(dir, "c.pem"));
	const svc = https.createServer({ key: fs.readFileSync(path.join(dir, "k.pem")), cert }, (req, res) => (res.writeHead(201), res.end()));
	await new Promise((r) => svc.listen(0, "127.0.0.1", r));
	try {
		const status = await new Promise((resolve) => {
			const req = https.request(`https://push.test:${svc.address().port}/x`, { method: "POST", ca: cert, lookup: pinnedLookup("127.0.0.1", 4) }, (res) => (res.resume(), resolve(res.statusCode)));
			req.on("error", (e) => resolve(e.message));
			req.end();
		});
		assert.equal(status, 201);
	} finally {
		svc.close();
	}
});
