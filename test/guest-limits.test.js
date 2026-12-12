// Guest (public) mode limits from the 1.4.16 security review: nothing a stranger can do should cost
// the server unbounded memory or CPU, or let them push Orivel's own address into an IRC throttle.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { ipBucket, ipSite } from "../server/guest.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => {
	const end = Date.now() + ms;
	while (!f() && Date.now() < end) await wait(25);
	return f();
};

async function setup(guest = {}, extra = {}) {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-glimits-"));
	loadConfig(home);
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		defaultNetwork: { name: "Example Chat", host: "127.0.0.1", port: ircPort, tls: false },
		webirc: { "*": "s3cret" },
		prefetch: { enabled: true, proxyImages: true },
		guest: { enabled: true, port: 0, channels: ["#chat"], powBits: 0, graceSeconds: 30, partMessage: "Bye from web chat", quitMessage: "Web chat closed", ...guest },
		...extra,
	});
	await server.listen();
	const G = `http://127.0.0.1:${server.guestHttp.address().port}`;
	return { ircd, server, G, close: async () => (await server.close(), await ircd.close()) };
}

async function join(G, nick, headers = {}) {
	const r = await fetch(G + "/api/guest", { method: "POST", headers, body: JSON.stringify({ nick }) });
	assert.equal(r.status, 200, `join as ${nick}`);
	return r.headers.get("set-cookie").split(";")[0];
}

function socket(G, cookie) {
	const ws = new WebSocket(`ws${G.slice(4)}/ws`, { headers: { cookie, origin: G } });
	ws.inbox = [];
	ws.on("message", (d) => ws.inbox.push(JSON.parse(d)));
	ws.closed = new Promise((r) => ws.on("close", (code) => r(code)));
	return new Promise((ok, bad) => (ws.on("open", () => ok(ws)), ws.on("error", bad)));
}

const solve = (challenge, bits) => {
	for (let n = 0; ; n++) {
		const h = crypto.createHash("sha256").update(`${challenge}:${n}`).digest();
		let ok = true;
		for (let i = 0; i < bits && ok; i++) if (h[i >> 3] & (0x80 >> (i & 7))) ok = false;
		if (ok) return String(n);
	}
};

test("IPv6 sites: /48 grouping alongside /64", () => {
	assert.equal(ipBucket("2a00:23c7:1234:5601:abcd::1", 48), "2a00:23c7:1234::/48");
	assert.equal(ipSite("2a00:23c7:1234:ffff::9"), "2a00:23c7:1234::/48");
	assert.equal(ipSite("95.214.228.39"), null);
	assert.equal(ipBucket("2a00:23c7:1234:5601::1"), "2a00:23c7:1234:5601::/64", "the default is still /64");
});

test("proof-of-work challenges cost the server nothing to hand out, and are signed, bound and single-use", async () => {
	const t = await setup({ powBits: 4 });
	try {
		const { server, G } = t;
		for (let i = 0; i < 2000; i++) server.apiGuestChallenge({ headers: {}, socket: { remoteAddress: "127.0.0.1" } }, { setHeader() {}, writeHead() {}, end() {} });
		assert.equal(server.powUsed?.size || 0, 0, "nothing stored per challenge");
		assert.equal(server.powChallenges, undefined, "the old per-challenge map is gone");

		const { challenge, bits } = await (await fetch(G + "/api/guest/challenge")).json();
		assert.equal(bits, 4);
		const nonce = solve(challenge, bits);
		assert.equal(server.checkProofOfWork({ challenge, nonce }, "203.0.113.9"), false, "bound to the address that asked");
		const [, exp, rnd, sig] = challenge.split(".");
		const cheap = `1.${exp}.${rnd}.${sig}`;
		assert.equal(server.checkProofOfWork({ challenge: cheap, nonce: solve(cheap, 1) }, "127.0.0.1"), false, "difficulty can't be lowered");
		assert.equal(server.checkProofOfWork({ challenge: `${bits}.${Date.now() + 1e9}.${rnd}.${sig}`, nonce }, "127.0.0.1"), false, "expiry can't be extended");

		let r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Solved", pow: { challenge, nonce } }) });
		assert.equal(r.status, 200);
		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Replay", pow: { challenge, nonce } }) });
		assert.equal(r.status, 400, "used once only");

		// Harder as the chat fills up
		server.config.guest.maxTotal = 10;
		for (let i = 0; i < 5; i++) server.guests.set("fake" + i, {});
		assert.equal(server.powBitsNow(), 6, "+2 bits at half full");
		for (let i = 5; i < 8; i++) server.guests.set("fake" + i, {});
		assert.equal(server.powBitsNow(), 8, "+4 bits at 80%");
		for (let i = 0; i < 8; i++) server.guests.delete("fake" + i);
	} finally {
		await t.close();
	}
});

test("trustProxy uses the address the proxy added, and IPv6 /48 sites have their own limits", async () => {
	const t = await setup({ maxPerIp: 5, maxPerSite: 2, perSitePerHour: 3 }, { trustProxy: true });
	try {
		const { server, G, ircd } = t;
		// The client can put anything first; the proxy appends what it saw.
		await join(G, "Proxied", { "x-forwarded-for": "198.51.100.66, 2001:db8:aaaa:1::5" });
		const webirc = await ircd.waitFor((m) => m.command === "WEBIRC", 3000);
		assert.equal(webirc.params[3], "2001:db8:aaaa:1::5", "WEBIRC carries the proxy's view, not the client's claim");
		assert.equal([...server.guests.values()][0].ipSite, "2001:db8:aaaa::/48");

		await join(G, "Second", { "x-forwarded-for": "2001:db8:aaaa:2::5" });
		let r = await fetch(G + "/api/guest", { method: "POST", headers: { "x-forwarded-for": "2001:db8:aaaa:3::5" }, body: JSON.stringify({ nick: "Third" }) });
		assert.equal(r.status, 429, "a third /64 from the same /48 is refused while two are online");
		assert.match((await r.json()).error, /network/);
		await join(G, "Elsewhere", { "x-forwarded-for": "2001:db8:bbbb:1::5" });
	} finally {
		await t.close();
	}
});

test("a guest can't open conversations without limit, or with absurd names", async () => {
	const t = await setup({ maxConversations: 5 });
	try {
		const { server, G, ircd } = t;
		const ws = await socket(G, await join(G, "Opener"));
		await ircd.waitFor((m) => m.command === "JOIN", 3000);
		const net = [...server.guests.values()][0].networks.get("net");
		const send = (m) => ws.send(JSON.stringify({ netId: "net", ...m }));
		const convs = () => [...net.buffers.values()].filter((b) => b.type !== "server").length;

		send({ t: "open", name: "x".repeat(5000), reqId: 1 });
		await until(() => ws.inbox.some((m) => m.reqId === 1));
		assert.match(ws.inbox.find((m) => m.reqId === 1).error, /too long/);

		for (let i = 0; i < 10; i++) send({ t: "open", name: "friend" + i, reqId: 100 + i });
		await until(() => ws.inbox.filter((m) => m.reqId >= 100).length === 10);
		assert.equal(convs(), 5, "#chat plus four DMs, then refused");
		assert.match(ws.inbox.find((m) => m.reqId === 109).error, /limited to 5 conversations/);

		// The same cap through /query, /msg and /join
		send({ t: "send", text: "/query another" });
		send({ t: "send", text: "/msg yetanother hi" });
		send({ t: "send", text: "/join #more" });
		await wait(300);
		assert.equal(convs(), 5);
		assert.ok(!ircd.received.some((m) => m.command === "JOIN" && m.params[0] === "#more"), "no JOIN sent");
		assert.ok(!ircd.received.some((m) => m.command === "PRIVMSG" && m.params[0] === "yetanother"));
		ws.close();
	} finally {
		await t.close();
	}
});

test("a guest's reconnects are limited however they ask, and /raw can't change their quit or part text", async () => {
	const t = await setup();
	try {
		const { server, G, ircd } = t;
		const ws = await socket(G, await join(G, "Cycler"));
		await ircd.waitFor((m) => m.command === "JOIN", 3000);
		const net = [...server.guests.values()][0].networks.get("net");
		const send = (m) => ws.send(JSON.stringify({ netId: "net", ...m }));

		send({ t: "send", text: "/raw PART #chat :my own goodbye" });
		const part = await ircd.waitFor((m) => m.command === "PART", 3000);
		assert.deepEqual(part.params, ["#chat", "Bye from web chat"]);
		send({ t: "send", text: "/quote QUIT :my own quit" });
		const quit = await ircd.waitFor((m) => m.command === "QUIT", 3000);
		assert.equal(quit.params[0], "Web chat closed");

		const webircs = () => ircd.received.filter((m) => m.command === "WEBIRC").length;
		const before = webircs();
		for (let i = 0; i < 4; i++) {
			await until(() => !net.conn?.registered);
			send({ t: "send", text: "/connect" });
			await until(() => net.conn?.registered);
			send({ t: "send", text: "/disconnect" });
		}
		await until(() => !net.conn?.registered);
		send({ t: "network-connect", reqId: 7 });
		await until(() => net.conn?.registered);
		send({ t: "send", text: "/disconnect" });
		await until(() => !net.conn?.registered);
		send({ t: "send", text: "/connect" });
		send({ t: "network-connect", reqId: 8 });
		await wait(500);
		assert.equal(webircs() - before, 5, "five reconnects in ten minutes, whichever way they're asked for");
		assert.match(ws.inbox.find((m) => m.reqId === 8).error, /Too many reconnects/);
		assert.ok(ws.inbox.filter((m) => m.reqId !== 8 && JSON.stringify(m).includes("Too many reconnects")).length >= 1, "the /connect refusal is shown in the chat too");
		ws.close();
	} finally {
		await t.close();
	}
});

test("a guest gets a limited number of tabs, and the extra one isn't listened to", async () => {
	const t = await setup({ maxTabs: 2 });
	try {
		const { server, G, ircd } = t;
		const cookie = await join(G, "Tabby");
		await ircd.waitFor((m) => m.command === "JOIN", 3000);
		const a = await socket(G, cookie);
		const b = await socket(G, cookie);
		const c = await socket(G, cookie);
		assert.equal(await Promise.race([c.closed, wait(3000).then(() => "still open")]), 4003, "closed with the code the page doesn't retry");
		assert.match(c.inbox.find((m) => m.t === "notice").text, /2 tabs/);
		const guest = [...server.guests.values()][0];
		assert.equal(guest.sockets.size, 2);
		a.close();
		b.close();
	} finally {
		await t.close();
	}
});

test("guests don't get link previews or the media proxy unless the admin allows it; avatars still work", async () => {
	const t = await setup();
	try {
		const { G } = t;
		const cookie = await join(G, "Looker");
		const ws = await socket(G, cookie);
		await until(() => ws.inbox.some((m) => m.t === "init"));
		assert.equal(ws.inbox.find((m) => m.t === "init").server.prefetch, false, "the page doesn't ask for previews");
		const u = encodeURIComponent("https://example.com/x.mp4");
		for (const p of [`/api/preview?url=${u}`, `/media?url=${u}`, `/thumb?src=${u}`]) {
			const r = await fetch(G + p, { headers: { cookie } });
			assert.equal(r.status, 404, p);
		}
		// /img is only limited: after 120 a minute it stops answering
		const st = t.server.guests.values().next().value;
		(st.guestRates ||= new Map()).set("img", Array(120).fill(Date.now()));
		t.server.imgCache.set("https://example.com/a.png", { time: Date.now(), type: "image/png", body: Buffer.from("png") });
		const r = await fetch(`${G}/img?url=${encodeURIComponent("https://example.com/a.png")}`, { headers: { cookie } });
		assert.equal(r.status, 404, "rate-limited");
		st.guestRates.set("img", []);
		const ok = await fetch(`${G}/img?url=${encodeURIComponent("https://example.com/a.png")}`, { headers: { cookie } });
		assert.equal(ok.status, 200, "served from cache within the limit");
		ws.close();
	} finally {
		await t.close();
	}
	const allowed = await setup({ linkPreviews: true });
	try {
		const cookie = await join(allowed.G, "Looker");
		const ws = await socket(allowed.G, cookie);
		await until(() => ws.inbox.some((m) => m.t === "init"));
		assert.equal(ws.inbox.find((m) => m.t === "init").server.prefetch, true);
		ws.close();
	} finally {
		await allowed.close();
	}
});

test("a guest's channel lists and history requests are rate-limited", async () => {
	const t = await setup();
	try {
		const { G, ircd } = t;
		const ws = await socket(G, await join(G, "Lister"));
		await ircd.waitFor((m) => m.command === "JOIN", 3000);
		for (let i = 0; i < 5; i++) ws.send(JSON.stringify({ t: "chanlist", netId: "net" }));
		await wait(400);
		assert.equal(ircd.received.filter((m) => m.command === "LIST").length, 3);
		ws.close();
	} finally {
		await t.close();
	}
});

test("guests logged in to a registered nick can upload an avatar; it's kept for that account and comes back next visit", async () => {
	const t = await setup({}, { uploads: { enabled: false } }); // general uploads off, like a public server
	try {
		const { server, G, ircd } = t;
		const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(200, 1)]);
		const post = (cookie, body = png, type = "image/png") => fetch(`${G}/api/avatar?net=net`, { method: "POST", headers: { cookie, "content-type": type }, body });

		// Not logged in to an account: refused, with the reason.
		const anon = await join(G, "Anon");
		let r = await post(anon);
		assert.equal(r.status, 403);
		assert.match((await r.json()).error, /registered nickname/);

		// Logged in (SASL with the password given when joining)
		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Regular", password: "hunter2" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		const net = () => [...server.guests.values()].find((s) => s.networks.get("net").nick === "Regular").networks.get("net");
		await until(() => net().conn?.account === "Regular" && net().conn.registered);
		const ws = await socket(G, cookie);
		await until(() => ws.inbox.some((m) => m.t === "init"));
		assert.equal(ws.inbox.find((m) => m.t === "init").server.avatarUploads, true, "the Upload button is enabled");

		r = await post(cookie, Buffer.from("not an image at all"), "image/png");
		assert.equal(r.status, 415, "checked by content, not by the declared type");
		r = await post(cookie);
		assert.equal(r.status, 200);
		const { url } = await r.json();
		assert.match(url, /\/uploads\/av-[\w-]+\/avatar\.png\?v=\d+$/);
		const dir = path.join(server.uploadsDir, url.match(/uploads\/(av-[\w-]+)/)[1]);
		r = await post(cookie, Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(100)]), "image/jpeg");
		assert.equal(r.status, 200);
		assert.deepEqual(fs.readdirSync(dir), ["avatar.jpg"], "a new upload replaces the old one");
		const served = await fetch(G + new URL((await r.json()).url).pathname);
		assert.equal(served.status, 200);
		ws.close();

		// Leaves, comes back another day with the same account: the avatar is published again by itself.
		await fetch(G + "/api/logout", { method: "POST", headers: { cookie } });
		await wait(300);
		const before = ircd.received.length;
		await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Regular", password: "hunter2" }) });
		const set = await ircd.waitFor((m, i) => m.command === "METADATA" && m.params[1] === "SET" && m.params[2] === "avatar" && ircd.received.indexOf(m) >= before, 3000);
		assert.match(set.params[3], /\/uploads\/av-[\w-]+\/avatar\.jpg\?v=\d+$/);
	} finally {
		await t.close();
	}
});

test("turning guest chat off with a config reload ends the guests already chatting", async () => {
	const { server, G, close } = await setup();
	try {
		const ws = await socket(G, await join(G, "Wanderer"));
		assert.equal(server.guests.size, 1);
		const file = path.join(server.home, "config.json");
		const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...cfg, guest: { enabled: false } }));
		server.reload();
		assert.equal(await Promise.race([ws.closed, wait(2000).then(() => "still open")]), 4001);
		assert.ok(ws.inbox.some((m) => m.t === "notice" && /turned off/.test(m.text)), "told why");
		assert.equal(server.guests.size, 0);
	} finally {
		await close();
	}
});

test("a guest who has left can't act through a window that hasn't finished closing", async () => {
	const { ircd, server, G, close } = await setup();
	try {
		const ws = await socket(G, await join(G, "Leaver"));
		await until(() => ircd.received.some((m) => m.command === "NICK"));
		let connects = 0;
		ircd.server.on("connection", () => connects++);
		const s = [...server.guests.values()][0];
		const timerBefore = s.endTimer;
		server.endGuest(s);
		ws.send(JSON.stringify({ t: "network-connect", netId: [...s.networks.keys()][0], reqId: 1 })); // sent before the close frame arrives
		await ws.closed;
		await wait(500);
		assert.equal(connects, 0, "no new IRC connection for a guest who is gone");
		assert.equal(s.endTimer, timerBefore, "and closing its windows didn't schedule another end");
	} finally {
		await close();
	}
});
