// Voice (and optionally video) calls between two people using Orivel on this installation (config "calls", default off).
//
// The audio goes browser to browser (WebRTC, encrypted end to end) through a TURN relay such as coturn; Orivel only
// hands out short-lived relay credentials and passes the call set-up messages (offer, answer, hang-up) from one
// person's session to the other's. Nothing about a call goes over IRC, and a call is only possible between people
// whose Orivel is on the same installation and on the same IRC network. Guests can't call or be called.
import crypto from "node:crypto";

export function callsConfig(config) {
	const c = config.calls || {};
	const turn = c.turn || {};
	return {
		enabled: c.enabled === true,
		urls: (Array.isArray(turn.urls) ? turn.urls : turn.urls ? [turn.urls] : []).map(String).filter((u) => /^turns?:[\w.:\[\]-]+(\?transport=(udp|tcp))?$/i.test(u)).slice(0, 6),
		secret: typeof turn.secret === "string" ? turn.secret : "",
		ttl: Math.max(300, Math.min(86400, Number(turn.ttlSeconds) || 3600)),
		// Peers see each other's address in a direct connection, which would undo IRC host cloaking: so by default
		// every call goes through the relay and the other person only ever sees the relay's address.
		relayOnly: c.relayOnly !== false,
		// Video is a separate switch (default off): the relay carries both people's video, which is real bandwidth.
		video: c.video === true,
		videoKbps: Math.max(100, Math.min(2500, Number(c.videoKbps) || 600)),
		ringSeconds: Math.max(10, Math.min(120, Number(c.ringSeconds) || 45)),
	};
}

export function callsReady(config) {
	const c = callsConfig(config);
	return c.enabled && c.urls.length > 0 && c.secret.length >= 16;
}

/** coturn "use-auth-secret": username = expiry:name, credential = base64(HMAC-SHA1(secret, username)). */
export function iceFor(config, username, now = Date.now()) {
	const c = callsConfig(config);
	const user = `${Math.floor(now / 1000) + c.ttl}:${String(username).replace(/[^\w.-]/g, "_").slice(0, 40)}`;
	const credential = crypto.createHmac("sha1", c.secret).update(user).digest("base64");
	return { iceServers: [{ urls: c.urls, username: user, credential }], relayOnly: c.relayOnly, ringSeconds: c.ringSeconds, video: c.video, videoKbps: c.videoKbps };
}

const KINDS = new Set(["offer", "answer", "decline", "busy", "end"]);
const REASONS = new Set(["", "unavailable", "timeout", "failed"]);

/** Checks what a browser sent; returns a clean {id, k, sdp?, reason?} or null. Nothing else is passed on. */
export function cleanSignal(s) {
	if (!s || typeof s !== "object") return null;
	if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(s.id)) || !KINDS.has(s.k)) return null;
	const out = { id: String(s.id), k: s.k };
	if (s.k === "offer" || s.k === "answer") {
		if (typeof s.sdp !== "string" || s.sdp.length > 24000 || !s.sdp.startsWith("v=0")) return null;
		out.sdp = s.sdp;
	}
	if (typeof s.reason === "string" && REASONS.has(s.reason)) out.reason = s.reason;
	return out;
}

/** The services account this connection is logged in to (SASL/900, or account-notify), or null: calls are for registered nicks only. */
export const accountOf = (net) => net.conn?.account || net.getUser?.(net.nick, false)?.account || null;

/**
 * Pass a call message from one of this installation's users to another. Returns { ok } or { ok: false, error }.
 * Quiet failures (they ignore you, they have calls off) look like "no answer" to the caller, so it can't be used to
 * find out who is ignoring whom.
 */
export function relaySignal(server, fromSession, fromNet, to, rawSignal) {
	const signal = cleanSignal(rawSignal);
	if (!signal) return { ok: false, error: "Bad call message" };
	const isOffer = signal.k === "offer";
	if (isOffer && !accountOf(fromNet)) return { ok: false, error: "Calls are only for registered nicks: log in to your account first (identify with NickServ)" };
	if (isOffer && !callsConfig(server.config).video && /^m=video /m.test(signal.sdp)) return { ok: false, error: "Video calls aren't available here" };
	const want = fromNet.fold(String(to || ""));
	if (!want || want === fromNet.fold(fromNet.nick || "")) return { ok: false, error: "You can't call yourself" };
	let target = null;
	for (const s of server.sessions.values()) {
		if (s === fromSession || s.guest) continue;
		for (const net of s.networks.values()) {
			if (net.conn?.registered && net.fold(net.nick || "") === want && net.sameIrcNetwork(fromNet)) target = net;
		}
	}
	if (!isOffer) fromSession.callSettled?.(signal.id);
	if (!target) return signal.k === "offer" ? { ok: false, error: `${to} isn't using this Orivel server (or isn't online): they can't be called from here` } : { ok: true };
	if (isOffer && !accountOf(target)) return { ok: false, error: `${to} isn't a registered nick, so they can't be called` };
	if (target.isIgnored({ nick: fromNet.nick })) return { ok: true };
	if (!isOffer) target.session.callSettled?.(signal.id);
	if (isOffer && target.session.callIncoming) target.session.callIncoming(target, fromNet.nick, accountOf(fromNet), signal, callsConfig(server.config).ringSeconds);
	else target.session.broadcast({ t: "call-signal", netId: target.id, from: fromNet.nick, account: accountOf(fromNet), signal });
	return { ok: true };
}
