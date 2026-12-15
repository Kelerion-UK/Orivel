// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291),
// using only node:crypto. Lets Orivel notify a phone or desktop when no Orivel tab is open.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import dns from "node:dns/promises";
import net from "node:net";
import { isPrivateAddress } from "./util.js";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const fromB64u = (s) => Buffer.from(String(s), "base64url");

/** Whether this push service accepts pushes that show no notification (only Mozilla's does). */
export function silentOk(endpoint) {
	try {
		return /(^|\.)push\.services\.mozilla\.com$/.test(new URL(endpoint).hostname);
	} catch {
		return false;
	}
}

/** What one subscription gets for `data`, or null for nothing (see OrivelServer.push). */
export function pushPayload(data, sub, okSilent = silentOk) {
	if (!data.type) return sub.noSound ? { ...data, silent: true } : data;
	if (okSilent(sub.endpoint)) return { ...data, visible: undefined };
	return data.visible || null;
}

/** Load (or create once) the server's VAPID key pair. */
export function loadVapid(home) {
	const file = path.join(home, "vapid.json");
	try {
		const v = JSON.parse(fs.readFileSync(file, "utf8"));
		if (v.publicKey && v.privateKey) return v;
	} catch {}
	const ecdh = crypto.createECDH("prime256v1");
	ecdh.generateKeys();
	const v = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()), created: Date.now() };
	fs.writeFileSync(file, JSON.stringify(v, null, "\t"), { mode: 0o600 });
	return v;
}

function vapidKeyObject(v) {
	const pub = fromB64u(v.publicKey);
	return crypto.createPrivateKey({
		key: { kty: "EC", crv: "P-256", d: v.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
		format: "jwk",
	});
}

/** Authorization header value for a push service origin. */
export function vapidAuth(v, audience, subject) {
	const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
	const claims = b64u(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
	const sig = crypto.sign("sha256", Buffer.from(`${header}.${claims}`), { key: vapidKeyObject(v), dsaEncoding: "ieee-p1363" });
	return `vapid t=${header}.${claims}.${b64u(sig)}, k=${v.publicKey}`;
}

/** RFC 8291 aes128gcm encryption of `payload` for a subscription's keys. */
export function encryptPayload(payload, { p256dh, auth }) {
	const uaPublic = fromB64u(p256dh);
	const authSecret = fromB64u(auth);
	if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("bad subscription keys");
	const as = crypto.createECDH("prime256v1");
	as.generateKeys();
	const asPublic = as.getPublicKey();
	const shared = as.computeSecret(uaPublic);
	const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
	const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));
	const salt = crypto.randomBytes(16);
	const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
	const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
	const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // single, last record
	const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
	const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
	const rs = Buffer.alloc(4);
	rs.writeUInt32BE(4096);
	return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** Decrypt (used by the tests, playing the browser). */
export function decryptPayload(body, uaEcdh, authSecret) {
	const salt = body.subarray(0, 16);
	const idlen = body[20];
	const asPublic = body.subarray(21, 21 + idlen);
	const ct = body.subarray(21 + idlen);
	const shared = uaEcdh.computeSecret(asPublic);
	const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaEcdh.getPublicKey(), asPublic]);
	const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));
	const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
	const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
	const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
	d.setAuthTag(ct.subarray(ct.length - 16));
	const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
	return plain.subarray(0, plain.lastIndexOf(2)).toString();
}

/** Only real push services: https, public address. (A subscription is user input.) */
export async function checkEndpoint(endpoint, { allowPrivate = false } = {}) {
	let u;
	try {
		u = new URL(endpoint);
	} catch {
		throw new Error("bad endpoint");
	}
	if (u.protocol !== "https:" || u.username || u.password) throw new Error("push endpoints must be https");
	if (allowPrivate) return u;
	const host = u.hostname.replace(/^\[|\]$/g, "");
	const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
	if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("push endpoint resolves to a private address");
	return { url: u, address: addrs[0].address, family: net.isIP(addrs[0].address) };
}

/**
 * A dns.lookup stand-in that always answers with the address checkEndpoint() approved.
 * Node's connect (autoSelectFamily, the default since Node 20) asks with { all: true } and needs an
 * array back; a bare address there fails every push with "Invalid IP address: undefined".
 */
export function pinnedLookup(address, family) {
	return (_host, opts, cb) => {
		if (typeof opts === "function") (cb = opts), (opts = {});
		if (opts?.all) cb(null, [{ address, family }]);
		else cb(null, address, family);
	};
}

/**
 * Send one notification. Resolves { status, gone } — gone means the subscription is dead
 * (404/410) and should be forgotten.
 */
export async function sendPush(sub, data, { vapid, subject = "mailto:admin@localhost", ttl = 3600, urgency = "high", allowPrivate = false, ca } = {}) {
	const checked = await checkEndpoint(sub.endpoint, { allowPrivate });
	const u = checked.url || checked;
	const body = encryptPayload(JSON.stringify(data), sub.keys || {});
	return new Promise((resolve) => {
		const req = https.request(
			u,
			{
				method: "POST",
				// Connect to the address we checked (no DNS rebinding between check and use).
				...(checked.address ? { lookup: pinnedLookup(checked.address, checked.family) } : {}),
				...(ca ? { ca } : {}),
				headers: {
					TTL: String(ttl),
					Urgency: urgency,
					"Content-Encoding": "aes128gcm",
					"Content-Type": "application/octet-stream",
					"Content-Length": body.length,
					Authorization: vapidAuth(vapid, u.origin, subject),
				},
				timeout: 15000,
			},
			(res) => {
				res.resume();
				resolve({ status: res.statusCode, gone: res.statusCode === 404 || res.statusCode === 410 });
			},
		);
		req.on("timeout", () => req.destroy(new Error("timeout")));
		req.on("error", (e) => resolve({ status: 0, error: e.message, gone: false }));
		req.end(body);
	});
}
