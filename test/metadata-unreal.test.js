// UnrealIRCd's metadata module offers `draft/metadata=maxsub=N` (limits) plus `draft/metadata-notify-2`
// (delivery), and only sends keys a client has subscribed to with METADATA * SUB. Orivel used to take
// notify-2 alone and never subscribe, so nobody's avatar reached it (IRCCloud ones still showed: they
// come from the ident, not metadata).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "../server/network.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";
import { MockIrcd } from "./mock-ircd.js";

const UNREAL_CAPS =
	"account-notify away-notify batch cap-notify chghost echo-message extended-join message-tags multi-prefix " +
	"server-time setname userhost-in-names draft/metadata-notify-2 draft/metadata=maxsub=10";
const tick = (ms = 150) => new Promise((r) => setTimeout(r, ms));

function fakeSession() {
	const events = [];
	return {
		username: "tester",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-md-")), "m.sqlite")),
		settings: { autoAway: false },
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
}

test("UnrealIRCd metadata: both caps requested, keys subscribed before joining, others' avatars arrive", async () => {
	const ircd = new MockIrcd({ caps: UNREAL_CAPS });
	const port = await ircd.listen();
	const session = fakeSession();
	const net = new Network(session, { host: "127.0.0.1", port, tls: false, nick: "me", autojoin: ["#chat"], metadata: { avatar: "https://orivel.example/uploads/x/avatar.webp" } });
	net.connect();
	try {
		const req = await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "REQ" && /metadata/.test(m.params[1]));
		const asked = ircd.received.filter((m) => m.command === "CAP" && m.params[0] === "REQ").flatMap((m) => m.params[1].split(" "));
		assert.ok(asked.includes("draft/metadata"), "the subscription flavour: " + req.params[1]);
		assert.ok(asked.includes("draft/metadata-notify-2"), "and the delivery cap");

		const sub = await ircd.waitFor((m) => m.command === "METADATA" && m.params[1] === "SUB", 3000);
		const subs = ircd.received.filter((m) => m.command === "METADATA" && m.params[1] === "SUB").flatMap((m) => m.params.slice(2));
		assert.ok(subs.includes("avatar"));
		assert.ok(subs.length <= 10, "maxsub=10 respected");
		const join = await ircd.waitFor((m) => m.command === "JOIN" && m.params[0] === "#chat", 3000);
		assert.ok(ircd.received.indexOf(sub) < ircd.received.indexOf(join), "subscribed before joining, so the join's metadata sync includes avatars");
		const set = await ircd.waitFor((m) => m.command === "METADATA" && m.params[1] === "SET");
		assert.deepEqual(set.params, ["*", "SET", "avatar", "https://orivel.example/uploads/x/avatar.webp"]);

		ircd.send(":me!me@host JOIN #chat");
		ircd.send(":mock.server 353 me = #chat :me Osprey");
		ircd.send(":mock.server 366 me #chat :End of NAMES");
		ircd.send(":mock.server METADATA Osprey avatar * :https://orivel.example/uploads/k/avatar.webp");
		await tick();
		assert.equal(net.getUser("Osprey")?.meta.avatar, "https://orivel.example/uploads/k/avatar.webp");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("after a hot update, a live connection that never subscribed asks for draft/metadata and subscribes, even with a stale CAP request pending", async () => {
	const ircd = new MockIrcd({ caps: UNREAL_CAPS });
	const port = await ircd.listen();
	const net = new Network(fakeSession(), { host: "127.0.0.1", port, tls: false, nick: "me", autojoin: [] });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "USER", 3000);
		await tick(300);
		const c = net.conn;
		assert.ok(c.registered);
		// As an older release left it, hours later: only notify-2 enabled, set up, nothing
		// subscribed, and a CAP request that was never answered.
		c.caps.enabled.delete("draft/metadata");
		c.metadata.subOk = undefined;
		c.metadata.resync = undefined;
		c.opts.metadata = { avatar: "https://old.example/from-hours-ago.png" };
		c.caps.requested.add("some/cap-never-answered");
		const before = ircd.received.length;
		c.hotAttach();
		await tick(300);
		const after = ircd.received.slice(before);
		assert.ok(after.some((m) => m.command === "CAP" && m.params[0] === "REQ" && m.params[1].includes("draft/metadata")));
		assert.ok(after.some((m) => m.command === "METADATA" && m.params[1] === "SUB" && m.params.includes("avatar")), "subscribes despite the stale request");
		assert.ok(!after.some((m) => m.command === "METADATA" && m.params[1] === "SET"), "doesn't re-publish our own avatar from when the connection opened");
		assert.ok(after.filter((m) => m.command === "METADATA" && m.params[1] === "SUB").flatMap((m) => m.params.slice(2)).length <= 10);

		// Not confirmed yet: the next hot update tries again. Once the server confirms (770), it stops.
		ircd.send(":mock.server 770 me :avatar");
		await tick(150);
		assert.equal(c.metadata.subOk, true);
		const n = ircd.received.length;
		c.hotAttach();
		await tick(200);
		assert.equal(ircd.received.length, n, "nothing more once subscribed");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("two Orivel users in a DM see each other's avatars even when IRC won't share them", async () => {
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const { UserSession } = await import("../server/session.js");
	const { hashPassword } = await import("../server/auth.js");
	// No metadata on this IRC server at all, like UnrealIRCd refusing it outside shared channels.
	const ircd = new MockIrcd({ caps: "message-tags server-time echo-message" });
	const port = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-peer-md-"));
	loadConfig(home);
	for (const [name, nick, avatar] of [["cora", "Osprey", "https://orivel.example/uploads/k/avatar.webp"], ["bd", "{bright`star}TK", "https://orivel.example/uploads/b/avatar.webp"]]) {
		const f = UserSession.create(path.join(home, "users"), name, hashPassword("x"));
		const d = JSON.parse(fs.readFileSync(f));
		d.networks = [{ id: "n1", name: "Example", host: "127.0.0.1", port, tls: false, nick, autojoin: [], queries: [name === "cora" ? "{bright`star}TK" : "Osprey"], metadata: { avatar, "display-name": name } }];
		fs.writeFileSync(f, JSON.stringify(d));
	}
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, control: false });
	await server.listen();
	try {
		const kel = server.sessions.get("cora").networks.get("n1");
		const bd = server.sessions.get("bd").networks.get("n1");
		const end = Date.now() + 3000;
		while (!(kel.conn?.registered && bd.conn?.registered) && Date.now() < end) await tick(50);
		const src = (v) => decodeURIComponent(String(v?.avatar ?? "null")).replace(/^\/img\?url=/, ""); // may be proxied via /img
		// No message exchanged and no shared channel: the DM window still gets their avatar.
		assert.equal(kel.getUser("{bright`star}TK"), undefined, "nobody known yet");
		const init = server.sessions.get("cora").initPayload();
		const dm = [...kel.buffers.values()].find((b) => b.type === "query");
		assert.equal(src(init.members[dm.id]?.[0]), "https://orivel.example/uploads/b/avatar.webp", "page load carries the DM partner's avatar");
		const herForHim = kel.userView(kel.getUser("{BRIGHT`STAR}tk", true));
		assert.equal(src(herForHim), "https://orivel.example/uploads/b/avatar.webp", "found despite different case");
		assert.equal(herForHim.meta["display-name"], "bd");
		assert.equal(src(bd.userView(bd.getUser("osprey", true))), "https://orivel.example/uploads/k/avatar.webp");

		// She changes it: his open tabs get the new one straight away.
		const sent = [];
		const s = server.sessions.get("cora");
		const orig = s.broadcast.bind(s);
		s.broadcast = (m) => (sent.push(m), orig(m));
		bd.setMetadata("avatar", "https://orivel.example/uploads/b2/avatar.webp");
		const upd = sent.filter((m) => m.t === "user" && m.user.nick.toLowerCase().includes("star")).pop();
		assert.equal(src(upd?.user), "https://orivel.example/uploads/b2/avatar.webp");

		// Her own current profile beats an older value IRC gave earlier: IRC stops updating it once you share
		// no channel, and her connection is the one holding that nick (Dec 2026: a stale avatar in a DM).
		kel.getUser("{bright`star}TK").meta.avatar = "https://irc.example/from-irc.png";
		assert.equal(src(kel.userView(kel.getUser("{bright`star}TK"))), "https://orivel.example/uploads/b2/avatar.webp");
		// Someone else using a nick no Orivel user has gets nothing extra.
		assert.equal(kel.userView(kel.getUser("stranger", true)).avatar, null);
	} finally {
		await server.close();
		await ircd.close();
	}
});

test("ISUPPORT inside a draft/isupport batch (UnrealIRCd) is understood; live connections ask for it again", async () => {
	const ircd = new MockIrcd({ caps: UNREAL_CAPS });
	const port = await ircd.listen();
	const net = new Network(fakeSession(), { host: "127.0.0.1", port, tls: false, nick: "me", autojoin: [] });
	net.connect();
	try {
		await ircd.waitFor((m) => m.command === "USER", 3000);
		await tick(300);
		const c = net.conn;
		c.isupport.clear();
		// Someone known before CASEMAPPING arrives (keyed rfc1459-style: {x} == [x])
		net.getUser("{Bea}TK", true).meta.avatar = "https://x/bea.png";
		ircd.send(":mock.server BATCH +isu draft/isupport");
		ircd.send("@batch=isu :mock.server 005 me NETWORK=ExampleChat CASEMAPPING=ascii PREFIX=(qaohv)~&@%+ :are supported by this server");
		ircd.send(":mock.server BATCH -isu");
		await tick(200);
		assert.equal(c.isupport.get("NETWORK"), "ExampleChat");
		assert.equal(net.ircNetworkName(), "ExampleChat");
		assert.equal(c.isupport.get("CASEMAPPING"), "ascii");
		assert.equal(net.getUser("{bea}tk")?.meta.avatar, "https://x/bea.png", "re-keyed to ascii folding");
		assert.equal(net.getUser("[bea]tk"), undefined, "[ ] and { } differ under ascii");

		// A live connection from an older release, with nothing learned: hot update asks again.
		c.isupport.clear();
		c.isupportRequested = false;
		const before = ircd.received.length;
		c.hotAttach();
		await tick(150);
		assert.ok(ircd.received.slice(before).some((m) => m.command === "VERSION"));
		const msgs = [];
		net.conn.on("message", (m) => msgs.push(m.command));
		ircd.send(":mock.server 351 me UnrealIRCd-6.2.8. mock.server :FhinXeOoZE");
		await tick(100);
		assert.ok(!msgs.includes("351"), "the version reply isn't shown");
	} finally {
		net.disconnect();
		await ircd.close();
	}
});

test("your own entry shows your saved avatar even if its record lost the metadata", async () => {
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const { UserSession } = await import("../server/session.js");
	const { hashPassword } = await import("../server/auth.js");
	const ircd = new MockIrcd({ caps: "message-tags server-time echo-message" });
	const port = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-self-md-"));
	loadConfig(home);
	const f = UserSession.create(path.join(home, "users"), "amy", hashPassword("x"));
	const d = JSON.parse(fs.readFileSync(f));
	d.networks = [{ id: "n1", name: "Example", host: "127.0.0.1", port, tls: false, nick: "Amy", autojoin: [], metadata: { avatar: "https://orivel.example/uploads/a/avatar.webp", color: "#ff0000" } }];
	fs.writeFileSync(f, JSON.stringify(d));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, control: false });
	await server.listen();
	try {
		const net = server.sessions.get("amy").networks.get("n1");
		const end = Date.now() + 3000;
		while (!net.conn?.registered && Date.now() < end) await tick(50);
		const me = net.getUser("Amy", true);
		me.meta = {}; // as if the record had been made fresh or cleared
		const view = net.userView(me);
		assert.match(decodeURIComponent(view.avatar || ""), /uploads\/a\/avatar\.webp/);
		assert.equal(view.meta.color, "#ff0000");
		me.meta.avatar = "https://orivel.example/uploads/b/avatar.webp"; // what IRC says still wins
		assert.match(decodeURIComponent(net.userView(me).avatar), /uploads\/b\/avatar\.webp/);
	} finally {
		await server.close();
		await ircd.close();
	}
});
