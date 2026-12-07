// Guest web chat on its own port: pick a nick, chat, leave — nothing kept; WEBIRC carries the
// guest's IP; account logins don't work there (and guest cookies don't work on the account port).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";
import { handleCommand } from "../server/commands.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("guest chat: join with a nick, WEBIRC, restrictions, leave and forget", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-guest-"));
	loadConfig(home);
	UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		defaultNetwork: { name: "Example Chat", host: "127.0.0.1", port: ircPort, tls: false },
		webirc: { "127.0.0.1": "s3cret" },
		guest: { enabled: true, port: 0, channels: ["#chat"], maxPerIp: 2, graceSeconds: 1 },
	});
	const { port } = await server.listen();
	const gport = server.guestHttp.address().port;
	const G = `http://127.0.0.1:${gport}`;
	const A = `http://127.0.0.1:${port}`;
	try {
		// Not signed in yet: the guest port says so and offers the channels.
		let r = await fetch(G + "/api/me");
		assert.equal(r.status, 401);
		assert.deepEqual((await r.json()).channels, ["#chat"]);
		// Account login is refused on the guest port.
		r = await fetch(G + "/api/login", { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
		assert.equal(r.status, 403);
		// …and an account cookie from the main port isn't accepted there.
		r = await fetch(A + "/api/login", { method: "POST", body: JSON.stringify({ username: "alice", password: "pw" }) });
		const accountCookie = r.headers.get("set-cookie").split(";")[0];
		r = await fetch(G + "/api/me", { headers: { cookie: accountCookie } });
		assert.equal(r.status, 401);

		// Bad nick
		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "9lives" }) });
		assert.equal(r.status, 400);

		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Visitor" }) });
		assert.equal(r.status, 200);
		const cookie = r.headers.get("set-cookie").split(";")[0];
		assert.match(r.headers.get("set-cookie"), /^orivel_guest=.*HttpOnly/);
		assert.doesNotMatch(r.headers.get("set-cookie"), /Max-Age/, "a session cookie");
		const webirc = await ircd.waitFor((m) => m.command === "WEBIRC", 3000);
		assert.deepEqual(webirc.params.slice(0, 1), ["s3cret"]);
		assert.equal(webirc.params[3], "127.0.0.1", "the guest's IP goes to the IRC server");
		await ircd.waitFor((m) => m.command === "JOIN" && m.params[0] === "#chat", 3000);

		// The guest cookie doesn't work on the account port.
		r = await fetch(A + "/api/me", { headers: { cookie } });
		assert.equal(r.status, 401);
		r = await fetch(G + "/api/me", { headers: { cookie } });
		assert.equal((await r.json()).user, "Visitor");

		const ws = new WebSocket(`ws://127.0.0.1:${gport}/ws`, { headers: { cookie } });
		const inbox = [];
		ws.on("message", (d) => inbox.push(JSON.parse(d)));
		await new Promise((res) => ws.on("open", res));
		await wait(300);
		assert.ok(inbox.find((m) => m.t === "init"));
		ws.send(JSON.stringify({ t: "network-add", reqId: 5, network: { host: "evil.example", port: 6667 } }));
		await wait(200);
		assert.match(inbox.find((m) => m.reqId === 5).error, /guest/);

		// Messages live in memory only, never in the account database or text logs.
		ircd.send(":alice!a@h PRIVMSG #chat :hi visitor");
		await wait(300);
		const g = [...server.guests.values()][0];
		assert.ok(g.store !== server.store);
		assert.ok(g.store.before(g.username, "net", "#chat", Date.now() + 1000, 5).length);
		assert.equal(server.store.before(g.username, "net", "#chat", Date.now() + 1000, 5).length, 0);

		// A channel one guest joins never becomes everyone's default (it once did: every guest's
		// autojoin list was the config's own array, so the next guest joined it too).
		ircd.send(":Visitor!v@h JOIN #secret");
		await wait(300);
		assert.ok(g.networks.get("net").config.autojoin.includes("#secret"));
		assert.deepEqual(server.config.guest.channels, ["#chat"]);
		assert.deepEqual((await (await fetch(G + "/api/me")).json()).channels, ["#chat"]);

		// `orivel guests`: who's on, from where, in which channels
		const listed = server.listGuests();
		assert.equal(listed.length, 1);
		assert.equal(listed[0].nick, "Visitor");
		assert.equal(listed[0].ip, "127.0.0.1");
		assert.ok(listed[0].channels.includes("#secret"), "channels the guest is in");

		// "layouts": "registered": guests only once logged in to their account, told when it changes
		const sent = [];
		const realBroadcast = g.broadcast.bind(g);
		g.broadcast = (m) => (sent.push(m), realBroadcast(m));
		assert.equal(g.layoutsAllowed(), false, "off by default");
		server.config.layouts = "registered";
		assert.equal(g.layoutsAllowed(), false, "not logged in");
		assert.equal(g.initPayload().server.layouts, false);
		ircd.send(":mock.server 900 Visitor Visitor!v@h Visitor :You are now logged in as Visitor");
		await wait(300);
		assert.equal(g.layoutsAllowed(), true, "logged in");
		assert.deepEqual(sent.filter((m) => m.t === "layouts"), [{ t: "layouts", allowed: true }]);
		ircd.send(":mock.server 901 Visitor Visitor!v@h :You are now logged out");
		await wait(300);
		assert.deepEqual(sent.filter((m) => m.t === "layouts").at(-1), { t: "layouts", allowed: false });
		server.config.layouts = true;
		assert.equal(g.layoutsAllowed(), true, "true: everyone");
		delete server.config.layouts;
		g.broadcast = realBroadcast;

		// Sessions end after maxHours (12 by default); 0 means no limit
		assert.ok(g.ageTimer, "the first guest has a time limit");
		server.config.guest.maxHours = 0;
		// Per-IP limit (2): one more is fine, the third is refused.
		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Second" }) });
		assert.equal(r.status, 200);
		const second = [...server.guests.values()].find((x) => x !== g);
		assert.equal(second.ageTimer, undefined, "maxHours 0: no time limit");
		assert.ok(g.ageTimer, "until the config is reloaded…");
		g.armAgeTimer(); // what a reload does for every guest
		assert.equal(g.ageTimer, undefined, "…then guests already here get the new limit too");
		delete server.config.guest.maxHours;
		g.armAgeTimer();
		second.armAgeTimer();
		assert.ok(g.ageTimer && second.ageTimer, "and back");
		assert.deepEqual(second.networks.get("net").config.autojoin, ["#chat"], "the next guest only gets the default channel");

		// Notify list: only once logged in to a registered nick, then kept for that account.
		const vnet = g.networks.get("net");
		const vserver = vnet.buffers.get("*server*");
		handleCommand(vnet, vserver, "/notify Pal", {});
		assert.deepEqual(vnet.config.notify, [], "not logged in: no notify list");
		vnet.conn.account = "VisAcct";
		vnet.onLoggedIn();
		handleCommand(vnet, vserver, "/notify Pal", {});
		assert.deepEqual(vnet.config.notify, ["Pal"]);
		await ircd.waitFor((m) => m.command === "MONITOR" && m.params[0] === "+" && m.params[1] === "Pal", 3000);
		assert.equal(fs.readdirSync(path.join(home, "guest-notify")).length, 1, "saved per account, outside the uploads folder");
		await wait(300);
		const snet = second.networks.get("net");
		snet.conn.account = "visacct"; // another visit, same account
		snet.onLoggedIn();
		await wait(300);
		assert.deepEqual(snet.config.notify, ["Pal"], "the list comes back for that account");
		snet.conn.account = null; // logged out
		snet.loadGuestNotify();
		assert.deepEqual(snet.config.notify, [], "and goes away when they log out");
		r = await fetch(G + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Third" }) });
		assert.equal(r.status, 429);

		// Leave: QUIT with the configured message, everything forgotten.
		r = await fetch(G + "/api/logout", { method: "POST", headers: { cookie } });
		assert.equal(r.status, 200);
		await ircd.waitFor((m) => m.command === "QUIT" && /Web chat closed/.test(m.params[0] || ""), 3000);
		assert.ok(![...server.guests.values()].includes(g));
		assert.equal(g.store.before(g.username, "net", "#chat", Date.now() + 1000, 5).length, 0);
		// The second guest never opened a tab: gone after the grace period.
		await wait(1500);
		assert.equal(server.guests.size, 0);
		ws.close();
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("guest hardening: proof-of-work, IPv6 /64 grouping, history cap, public-only mode", async () => {
	const { ipBucket, GuestStore } = await import("../server/guest.js");
	assert.equal(ipBucket("2a00:23c7:1234:5601:abcd::1"), "2a00:23c7:1234:5601::/64");
	assert.equal(ipBucket("2a00:23c7:1234:5601:ffff:1:2:3"), "2a00:23c7:1234:5601::/64");
	assert.equal(ipBucket("95.214.228.39"), "95.214.228.39");

	const st = new GuestStore(20);
	for (let i = 0; i < 200; i++) st.insert("g1", "net", "#c", { id: "m" + i, time: 1000 + i, type: "message", nick: "a", text: "x" + i });
	assert.ok(st.before("g1", "net", "#c", 1e9, 500).length <= 70, "trimmed to roughly the cap");
	assert.equal(st.before("g1", "net", "#c", 1e9, 1)[0].text, "x199", "newest kept");

	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-guest2-"));
	loadConfig(home);
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		accounts: false,
		defaultNetwork: { name: "Example", host: "127.0.0.1", port: ircPort, tls: false },
		guest: { enabled: true, powBits: 8, graceSeconds: 1 },
	});
	const { port } = await server.listen();
	const B = `http://127.0.0.1:${port}`;
	try {
		assert.equal(server.guestHttp, undefined, "public-only: no second listener");
		let r = await fetch(B + "/api/login", { method: "POST", body: JSON.stringify({ username: "x", password: "y" }) });
		assert.equal(r.status, 403, "no account logins at all");
		r = await fetch(B + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "NoPow" }) });
		assert.equal(r.status, 400, "join without the check is refused");
		const { challenge, bits } = await (await fetch(B + "/api/guest/challenge")).json();
		assert.equal(bits, 8);
		const crypto = await import("node:crypto");
		let nonce = 0;
		for (;; nonce++) {
			const h = crypto.createHash("sha256").update(`${challenge}:${nonce}`).digest();
			if (h[0] === 0) break;
		}
		r = await fetch(B + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Solved", pow: { challenge, nonce: String(nonce) } }) });
		assert.equal(r.status, 200);
		r = await fetch(B + "/api/guest", { method: "POST", body: JSON.stringify({ nick: "Replay", pow: { challenge, nonce: String(nonce) } }) });
		assert.equal(r.status, 400, "a solved challenge can't be reused");
		assert.equal(server.status().guests.online, 1);
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("switching to public-only (accounts: false) closes the separate guest port", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-guest3-"));
	loadConfig(home);
	const server = new OrivelServer({
		...loadConfig(home),
		port: 0,
		host: "127.0.0.1",
		securityCheck: false,
		defaultNetwork: { name: "Example", host: "127.0.0.1", port: ircPort, tls: false },
		guest: { enabled: true, port: 0, powBits: 0 },
	});
	const { port } = await server.listen();
	try {
		const gport = server.guestHttp.address().port;
		assert.equal((await fetch(`http://127.0.0.1:${gport}/api/me`)).status, 401, "guest port open");
		server.config.accounts = false;
		await server.syncGuestListener();
		assert.equal(server.guestHttp, null);
		await assert.rejects(fetch(`http://127.0.0.1:${gport}/api/me`), "the old guest port is closed");
		const me = await (await fetch(`http://127.0.0.1:${port}/api/me`)).json();
		assert.equal(me.guest, true, "the main port is the guest chat now");
	} finally {
		await server.close();
		await ircd.close();
	}
});
