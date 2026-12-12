// Passkeys (W3C Web Authentication), without attestation. The browser hands over the public key itself
// (getPublicKey()), so no CBOR is parsed here. User verification (PIN, fingerprint, face) is required, which is
// what lets a passkey sign in on its own.
import crypto from "node:crypto";

export const ALGORITHMS = [-7, -8, -257]; // ES256, EdDSA, RS256

const b64 = (s) => Buffer.from(String(s || ""), "base64url");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

function clientData(json, type, challenge, origin) {
	const raw = b64(json);
	const d = JSON.parse(raw.toString("utf8"));
	if (d.type !== type) throw new Error("wrong kind of response");
	if (d.challenge !== challenge) throw new Error("wrong challenge");
	if (d.origin !== origin) throw new Error("wrong origin");
	return raw;
}

function authData(data, rpId) {
	const b = b64(data);
	if (b.length < 37 || !b.subarray(0, 32).equals(sha256(Buffer.from(rpId)))) throw new Error("wrong site");
	const flags = b[32];
	if (!(flags & 0x01) || !(flags & 0x04)) throw new Error("the device didn't verify you");
	return { raw: b, flags, count: b.readUInt32BE(33) };
}

const publicKey = (spki) => crypto.createPublicKey({ key: b64(spki), format: "der", type: "spki" });

/** A new passkey: returns what to store. */
export function verifyRegistration(r, { challenge, origin, rpId }) {
	clientData(r.clientDataJSON, "webauthn.create", challenge, origin);
	const a = authData(r.authenticatorData, rpId);
	if (!(a.flags & 0x40) || a.raw.length < 55) throw new Error("no credential in the response");
	const id = a.raw.subarray(55, 55 + a.raw.readUInt16BE(53)).toString("base64url");
	if (!id || id !== r.id || id.length > 1400) throw new Error("credential id mismatch");
	if (!ALGORITHMS.includes(r.alg)) throw new Error("unsupported kind of key");
	if (String(r.publicKey || "").length > 2000) throw new Error("key too large");
	publicKey(r.publicKey); // throws if it isn't one
	return { id, publicKey: r.publicKey, alg: r.alg, count: a.count, rpId };
}

/** A sign-in with a stored passkey: returns the new signature counter. */
export function verifyAssertion(r, cred, { challenge, origin, rpId }) {
	if (cred.rpId !== rpId) throw new Error("this passkey belongs to another address");
	const client = clientData(r.clientDataJSON, "webauthn.get", challenge, origin);
	const a = authData(r.authenticatorData, rpId);
	const signed = Buffer.concat([a.raw, sha256(client)]);
	const ok = crypto.verify(cred.alg === -8 ? null : "sha256", signed, publicKey(cred.publicKey), b64(r.signature));
	if (!ok) throw new Error("bad signature");
	// Counter went backwards, including to 0 after a real count (WebAuthn: either one non-zero). Both 0 is
	// normal: many passkeys never count. Accepting a drop to 0 would also store it and end the check for good.
	if ((a.count || cred.count) && a.count <= cred.count) throw new Error("this passkey may have been copied");
	return a.count;
}

// Challenges are signed rather than remembered: anyone can ask for one without signing in.
export function makeChallenge(secret, purpose, ttlMs = 300_000, now = Date.now()) {
	const body = Buffer.alloc(24);
	crypto.randomFillSync(body, 0, 16);
	body.writeBigUInt64BE(BigInt(now + ttlMs), 16);
	return Buffer.concat([body, crypto.createHmac("sha256", secret).update(purpose).update(body).digest()]).toString("base64url");
}

export function checkChallenge(secret, purpose, challenge, now = Date.now()) {
	const b = b64(challenge);
	if (b.length !== 56) return false;
	const body = b.subarray(0, 24);
	const mac = crypto.createHmac("sha256", secret).update(purpose).update(body).digest();
	return crypto.timingSafeEqual(mac, b.subarray(24)) && Number(body.readBigUInt64BE(16)) > now;
}
