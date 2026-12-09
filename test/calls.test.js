// Voice calls: off unless configured with a relay; credentials a coturn "use-auth-secret" server accepts; only
// whitelisted, size-limited call messages are passed on, and only between people on this installation.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { callsConfig, callsReady, cleanSignal, iceFor, relaySignal } from "../server/calls.js";
import { UserSession } from "../server/session.js";

const SECRET = "0123456789abcdef0123456789abcdef";
const config = { calls: { enabled: true, turn: { urls: ["turn:relay.example:3478?transport=udp", "javascript:alert(1)", "turn:relay.example:3478?transport=tcp"], secret: SECRET } } };
const SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n";

test("calls need enabled + a relay + a secret", () => {
	assert.equal(callsReady({}), false);
	assert.equal(callsReady({ calls: { enabled: true } }), false);
	assert.equal(callsReady({ calls: { enabled: true, turn: { urls: ["turn:x:3478"], secret: "short" } } }), false, "a weak secret is refused");
	assert.equal(callsReady({ calls: { enabled: false, turn: config.calls.turn } }), false);
	assert.equal(callsReady(config), true);
	assert.deepEqual(callsConfig(config).urls, ["turn:relay.example:3478?transport=udp", "turn:relay.example:3478?transport=tcp"], "only turn: URLs");
	assert.equal(callsConfig(config).relayOnly, true, "relay-only (addresses hidden) by default");
});

test("relay credentials are coturn REST credentials and expire", () => {
	const now = 1_800_000_000_000;
	const r = iceFor(config, "ann smith/../x", now);
	const [{ urls, username, credential }] = r.iceServers;
	assert.equal(urls.length, 2);
	assert.match(username, /^1800003600:ann_smith_{1,3}x$|^1800003600:[\w.-]+$/);
	assert.equal(credential, crypto.createHmac("sha1", SECRET).update(username).digest("base64"));
	assert.equal(r.relayOnly, true);
	assert.ok(!JSON.stringify(r).includes(SECRET), "the secret itself is never sent");
});

test("only well-formed call messages are accepted", () => {
	assert.deepEqual(cleanSignal({ id: "abcdef123456", k: "offer", sdp: SDP, evil: "x" }), { id: "abcdef123456", k: "offer", sdp: SDP });
	assert.equal(cleanSignal({ id: "short", k: "offer", sdp: SDP }), null);
	assert.equal(cleanSignal({ id: "abcdef123456", k: "ping" }), null);
	assert.equal(cleanSignal({ id: "abcdef123456", k: "offer", sdp: "not sdp" }), null);
	assert.equal(cleanSignal({ id: "abcdef123456", k: "offer", sdp: SDP + "a=x:" + "y".repeat(30000) }), null, "too long");
	assert.equal(cleanSignal({ id: "abcdef123456", k: "taken" }), null, "browsers can't fake the server's own message");
	assert.deepEqual(cleanSignal({ id: "abcdef123456", k: "decline", reason: "<script>" }), { id: "abcdef123456", k: "decline" });
});

function fakeNet(session, nick, { ircNet = "Net", ignores = [], registered = true } = {}) {
	const net = { id: "n-" + nick, session, buffers: new Map(), nick, conn: { registered, account: "acct-" + nick }, fold: (s) => s.toLowerCase(), sameIrcNetwork: (o) => o.ircNet === ircNet, ircNet, isIgnored: (m) => ignores.includes(m.nick.toLowerCase()) };
	session.networks.set(net.id, net);
	return net;
}
function installation() {
	const server = { sessions: new Map(), config };
	const session = (name) => {
		const s = { username: name, networks: new Map(), got: [], guest: false, broadcast(e) { this.got.push(e); } };
		server.sessions.set(name, s);
		return s;
	};
	return { server, session };
}

test("a call message goes to the other person on this installation, and only there", () => {
	const { server, session } = installation();
	const sa = session("ann"), sb = session("bob"), sc = session("cat");
	const ann = fakeNet(sa, "Ann"), bob = fakeNet(sb, "Bob"), cat = fakeNet(sc, "Cat", { ircNet: "Other" });
	const offer = { id: "abcdef123456", k: "offer", sdp: SDP };
	assert.deepEqual(relaySignal(server, sa, ann, "bob", offer), { ok: true }, "nicks are matched case-insensitively");
	assert.equal(sb.got.length, 1);
	assert.deepEqual([sb.got[0].t, sb.got[0].netId, sb.got[0].from, sb.got[0].signal.k], ["call-signal", bob.id, "Ann", "offer"]);
	assert.equal(sa.got.length + sc.got.length, 0);
	assert.equal(relaySignal(server, sa, ann, "Cat", offer).ok, false, "someone on another IRC network can't be called");
	assert.equal(relaySignal(server, sa, ann, "nobody", offer).ok, false, "not on this installation");
	assert.equal(relaySignal(server, sa, ann, "nobody", { id: "abcdef123456", k: "end" }).ok, true, "a hang-up to nobody is harmless");
	assert.equal(relaySignal(server, sa, ann, "ann", offer).ok, false, "not yourself");
	assert.equal(relaySignal(server, sa, ann, "bob", { id: "x", k: "offer" }).ok, false);
});

test("someone who ignores you just looks like they didn't answer", () => {
	const { server, session } = installation();
	const sa = session("ann"), sb = session("bob");
	const ann = fakeNet(sa, "Ann");
	fakeNet(sb, "Bob", { ignores: ["ann"] });
	assert.deepEqual(relaySignal(server, sa, ann, "Bob", { id: "abcdef123456", k: "offer", sdp: SDP }), { ok: true });
	assert.equal(sb.got.length, 0);
});

test("browser messages: ICE needs the feature on; signalling is rate-limited; guests are refused; other tabs stop ringing", async () => {
	const { server, session } = installation();
	const sa = session("ann"), sb = session("bob");
	const ann = fakeNet(sa, "Ann");
	fakeNet(sb, "Bob");
	const wsA = { readyState: 1, out: [] }, wsA2 = { readyState: 1, out: [] };
	Object.assign(sa, { server, sockets: new Set([wsA, wsA2]), findBuffer: UserSession.prototype.findBuffer, send: (ws, o) => ws.out.push(o) });
	const ask = async (m) => {
		wsA.out.length = 0;
		await UserSession.prototype.onClientMessage.call(sa, wsA, { reqId: "r", ...m });
		return wsA.out.at(-1);
	};
	const off = { ...server.config };
	server.config = {};
	assert.equal((await ask({ t: "call-ice" })).ok, false, "off by default");
	server.config = off;
	const ice = await ask({ t: "call-ice" });
	assert.equal(ice.ok, true);
	assert.equal(ice.iceServers[0].urls.length, 2);
	for (let i = 0; i < 3; i++) assert.equal((await ask({ t: "call-signal", netId: ann.id, to: "Bob", signal: { id: "abcdef12345" + i, k: "offer", sdp: SDP } })).ok, true);
	assert.match((await ask({ t: "call-signal", netId: ann.id, to: "Bob", signal: { id: "abcdef123459", k: "offer", sdp: SDP } })).error, /Too many/, "4th offer within a minute");
	// Bob declines on one tab: his other tab stops ringing
	const sb2 = sb;
	const wsB = { readyState: 1, out: [] }, wsB2 = { readyState: 1, out: [] };
	Object.assign(sb2, { server, sockets: new Set([wsB, wsB2]), findBuffer: UserSession.prototype.findBuffer, send: (ws, o) => ws.out.push(o) });
	const bob = [...sb.networks.values()][0];
	await UserSession.prototype.onClientMessage.call(sb2, wsB, { reqId: "r", t: "call-signal", netId: bob.id, to: "Ann", signal: { id: "abcdef123450", k: "decline" } });
	assert.equal(wsB2.out.at(-1).signal.k, "taken");
	assert.equal(wsB.out.some((o) => o.signal?.k === "taken"), false);
	sa.guest = true;
	assert.equal((await ask({ t: "call-ice" })).ok, false, "guests can't");
});

test("calls are for registered nicks only, on both ends", () => {
	const { server, session } = installation();
	const sa = session("ann"), sb = session("bob");
	const ann = fakeNet(sa, "Ann"), bob = fakeNet(sb, "Bob");
	const offer = { id: "abcdef123456", k: "offer", sdp: SDP };
	ann.conn.account = null;
	assert.match(relaySignal(server, sa, ann, "Bob", offer).error, /registered nicks/, "an unregistered caller is refused");
	ann.conn.account = "ann";
	bob.conn.account = null;
	assert.match(relaySignal(server, sa, ann, "Bob", offer).error, /isn't a registered nick/, "an unregistered person can't be rung");
	assert.equal(sb.got.length, 0);
	bob.getUser = () => ({ account: "bob" }); // account-notify knows them even if SASL didn't report it
	assert.equal(relaySignal(server, sa, ann, "Bob", offer).ok, true);
	assert.equal(sb.got.at(-1).account, "ann", "the caller's account goes along");
});

test("video is its own switch: off unless config calls.video", () => {
	const { server, session } = installation();
	const sa = session("ann"), sb = session("bob");
	const ann = fakeNet(sa, "Ann");
	fakeNet(sb, "Bob");
	const videoSdp = SDP + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
	const offer = { id: "abcdef123456", k: "offer", sdp: videoSdp };
	assert.equal(callsConfig(config).video, false);
	assert.match(relaySignal(server, sa, ann, "Bob", offer).error, /Video calls aren't available/);
	assert.equal(sb.got.length, 0);
	server.config = { calls: { ...config.calls, video: true } };
	assert.equal(relaySignal(server, sa, ann, "Bob", offer).ok, true);
	assert.equal(iceFor(server.config, "ann").video, true);
	assert.equal(callsConfig({ calls: { video: true, videoKbps: 99999 } }).videoKbps, 2500, "bitrate is capped");
});
