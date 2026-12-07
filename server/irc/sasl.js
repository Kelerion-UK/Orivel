// SASL mechanisms: PLAIN, EXTERNAL and SCRAM-SHA-256 / SCRAM-SHA-1 (RFC 5802 / 7677).
import crypto from "node:crypto";

export const SUPPORTED_MECHS = ["SCRAM-SHA-256", "SCRAM-SHA-1", "PLAIN", "EXTERNAL"];

/** Pick the strongest mechanism the server offers that we can do with the given credentials. */
export function chooseMechanism(preferred, offered, haveCert) {
	const offeredSet = offered ? new Set(offered.map((m) => m.toUpperCase())) : null;
	const ok = (m) => !offeredSet || offeredSet.has(m);
	if (preferred && preferred !== "AUTO") return ok(preferred) ? preferred : null;
	if (haveCert && ok("EXTERNAL")) return "EXTERNAL";
	for (const m of ["SCRAM-SHA-256", "SCRAM-SHA-1", "PLAIN"]) {
		// Without an offered list (CAP 3.1 servers) only PLAIN is a safe assumption.
		if (!offeredSet && m !== "PLAIN") continue;
		if (ok(m)) return m;
	}
	return null;
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

/** Returns an object with step(serverPayloadBase64) => clientPayload (utf8 string | Buffer | null) */
export function createMechanism(mech, account, password, nonce) {
	switch (mech) {
		case "PLAIN":
			return { step: () => `${account}\0${account}\0${password}` };
		case "EXTERNAL":
			return { step: () => "" };
		case "SCRAM-SHA-256":
			return scram("sha256", account, password, nonce);
		case "SCRAM-SHA-1":
			return scram("sha1", account, password, nonce);
		default:
			throw new Error("Unsupported SASL mechanism " + mech);
	}
}

function saslname(s) {
	return s.replace(/=/g, "=3D").replace(/,/g, "=2C");
}

function scram(hash, account, password, fixedNonce) {
	const nonce = fixedNonce || crypto.randomBytes(18).toString("base64");
	const clientFirstBare = `n=${saslname(account)},r=${nonce}`;
	let stage = 0;
	let serverSignature = null;
	const H = (data) => crypto.createHash(hash).update(data).digest();
	const HMAC = (key, data) => crypto.createHmac(hash, key).update(data).digest();
	const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i]));

	return {
		step(serverB64) {
			if (stage === 0) {
				stage = 1;
				return "n,," + clientFirstBare;
			}
			const serverMsg = Buffer.from(serverB64 || "", "base64").toString("utf8");
			const attrs = Object.fromEntries(
				serverMsg.split(",").map((kv) => [kv[0], kv.slice(2)]),
			);
			if (stage === 1) {
				stage = 2;
				if (!attrs.r?.startsWith(nonce)) throw new Error("SCRAM: server nonce mismatch");
				const salt = Buffer.from(attrs.s, "base64");
				const iterations = parseInt(attrs.i, 10);
				if (!(iterations > 0)) throw new Error("SCRAM: bad iteration count");
				const keyLen = hash === "sha256" ? 32 : 20;
				const salted = crypto.pbkdf2Sync(password.normalize("NFKC"), salt, iterations, keyLen, hash);
				const clientKey = HMAC(salted, "Client Key");
				const storedKey = H(clientKey);
				const clientFinalNoProof = `c=${b64("n,,")},r=${attrs.r}`;
				const authMessage = `${clientFirstBare},${serverMsg},${clientFinalNoProof}`;
				const clientSig = HMAC(storedKey, authMessage);
				const proof = xor(clientKey, clientSig).toString("base64");
				serverSignature = HMAC(HMAC(salted, "Server Key"), authMessage).toString("base64");
				return `${clientFinalNoProof},p=${proof}`;
			}
			if (stage === 2) {
				stage = 3;
				if (attrs.e) throw new Error("SCRAM: " + attrs.e);
				if (attrs.v !== serverSignature) throw new Error("SCRAM: server signature mismatch");
				return ""; // empty response ("+")
			}
			return null;
		},
	};
}

/** Encode a client payload into AUTHENTICATE lines (400 byte chunks, "+" terminator). */
export function authenticateChunks(payload) {
	const enc = Buffer.from(payload, "utf8").toString("base64");
	if (enc.length === 0) return ["+"];
	const chunks = [];
	for (let i = 0; i < enc.length; i += 400) chunks.push(enc.slice(i, i + 400));
	if (enc.length % 400 === 0) chunks.push("+");
	return chunks;
}
