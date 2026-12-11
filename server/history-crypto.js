// Encrypted message history: config "history": { "encrypt": "off" | "server" | "account" } (default off).
//
// "server": every stored message is encrypted (AES-256-GCM) with one key in a file on the server. Protects a
//   stolen disk, a copied database or a leaked backup (the key is left out of `orivel backup`); not someone
//   with root on the running server.
// "account": each account has its own X25519 key pair. The private half is only ever stored wrapped: by the
//   user's password (scrypt) and by each signed-in browser (a key derived from that browser's sign-in cookie,
//   which the server only keeps a hash of). Orivel can write a user's history at any time but read it only
//   while one of their devices is connected; it forgets the key when the last one closes.
//     - while a device is connected: rows use a random per-unlock AES key ("k1"), itself sealed to the public
//       key in history_keys, so reading stays fast;
//     - while none is: each row is sealed to the public key on its own ("e1": ephemeral X25519 + HKDF +
//       AES-256-GCM), so not even the server can read what arrived while the user was away; those rows are
//       re-encrypted with a "k1" key the next time the user unlocks.
//   Accounts that haven't unlocked yet (no key pair) are stored with the server key in the meantime.
//
// What stays readable in every mode: which account, network and conversation a row belongs to, its time,
// type and sender nick, and three flags (mentions you, sent by you, has a link). Text, tags, reactions and
// everything else in the message are encrypted. Rows are bound to their place with AES-GCM associated
// data (uid, network, msgid), so a row can't be moved to another account or swapped for another message.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MODES = ["off", "server", "account"];
export const ENC = { PLAIN: 0, SERVER: 1, ACCOUNT: 2 };
const B64 = "base64";
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function historyMode(config) {
	const m = config?.history?.encrypt;
	return MODES.includes(m) ? m : "off";
}

// ---------- AES-256-GCM ----------

function seal(key, aad, plain) {
	const nonce = crypto.randomBytes(12);
	const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
	if (aad) c.setAAD(Buffer.from(aad));
	const ct = Buffer.concat([c.update(plain), c.final()]);
	return Buffer.concat([nonce, ct, c.getAuthTag()]);
}
function open(key, aad, buf) {
	if (buf.length < 28) throw new Error("too short");
	const d = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
	if (aad) d.setAAD(Buffer.from(aad));
	d.setAuthTag(buf.subarray(buf.length - 16));
	return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
}

// ---------- X25519 sealing to a public key ----------

const rawPub = (k) => Buffer.from(k.export({ format: "jwk" }).x, "base64url");
const pubFromRaw = (raw) => crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: Buffer.from(raw).toString("base64url") }, format: "jwk" });

function boxKey(shared, ephRaw, userRaw) {
	return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([ephRaw, userRaw]), "orivel-history-v1", 32));
}
/** Seal `plain` so only the holder of `pub`'s private key can open it. */
export function sealTo(pub, aad, plain) {
	const eph = crypto.generateKeyPairSync("x25519");
	const ephRaw = rawPub(eph.publicKey);
	const key = boxKey(crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pub }), ephRaw, rawPub(pub));
	return Buffer.concat([ephRaw, seal(key, aad, plain)]);
}
export function openWith(priv, pub, aad, buf) {
	const ephRaw = buf.subarray(0, 32);
	const key = boxKey(crypto.diffieHellman({ privateKey: priv, publicKey: pubFromRaw(ephRaw) }), ephRaw, rawPub(pub));
	return open(key, aad, buf.subarray(32));
}

// ---------- the server key ----------

/** Read (or, with `create`, make) the server key file: 32 random bytes, base64, mode 0600. */
export function loadServerKey(file, { create = false } = {}) {
	if (!fs.existsSync(file)) {
		if (!create) return null;
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, crypto.randomBytes(32).toString(B64) + "\n", { mode: 0o600, flag: "wx" });
	}
	const key = Buffer.from(fs.readFileSync(file, "utf8").trim(), B64);
	if (key.length !== 32) throw new Error(`${file} isn't an Orivel history key (32 bytes, base64)`);
	return { key, kid: crypto.createHash("sha256").update(key).digest("hex").slice(0, 8), file };
}

// ---------- account keys (kept in the user's own file, always wrapped) ----------

export function scryptKey(password, salt) {
	return new Promise((res, rej) => crypto.scrypt(String(password).normalize("NFC"), salt, 32, SCRYPT, (e, k) => (e ? rej(e) : res(k))));
}
/** The key a signed-in browser's cookie unlocks: only that browser has the cookie; the server keeps a hash. */
export function deviceKey(rawToken, uid) {
	return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(String(rawToken)), "orivel-history-device-v1", String(uid), 32));
}
const privDer = (priv) => priv.export({ type: "pkcs8", format: "der" });
const privFromDer = (der) => crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });

/** A new key pair for `uid`, wrapped by its password (and the device that's signing in, if given). */
export async function enrol(uid, password, kek, tokenHash) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
	const rec = { v: 1, pub: rawPub(publicKey).toString(B64), created: Date.now(), password: [], devices: {} };
	await addPasswordWrap(rec, uid, privateKey, password);
	if (kek && tokenHash) addDeviceWrap(rec, uid, privateKey, kek, tokenHash);
	return { rec, priv: privateKey };
}
export async function addPasswordWrap(rec, uid, priv, password, { keepOld = false } = {}) {
	const salt = crypto.randomBytes(16);
	const wrap = { salt: salt.toString(B64), blob: seal(await scryptKey(password, salt), "pw:" + uid, privDer(priv)).toString(B64), at: Date.now() };
	rec.password = keepOld ? [wrap, ...(rec.password || [])].slice(0, 5) : [wrap];
}
/** `kek`: deviceKey(the browser's sign-in token, uid). */
export function addDeviceWrap(rec, uid, priv, kek, tokenHash) {
	rec.devices = { ...(rec.devices || {}), [tokenHash]: seal(kek, "dev:" + uid, privDer(priv)).toString(B64) };
}
/** Unwrap with a password (the current one, or an earlier one an admin reset left behind): { priv, index }. */
export async function unwrapWithPassword(rec, uid, password) {
	const list = rec?.password || [];
	for (let i = 0; i < list.length; i++) {
		try {
			return { priv: privFromDer(open(await scryptKey(password, Buffer.from(list[i].salt, B64)), "pw:" + uid, Buffer.from(list[i].blob, B64))), index: i };
		} catch {}
	}
	return null;
}
export function unwrapWithDevice(rec, uid, kek, tokenHash) {
	const w = rec?.devices?.[tokenHash];
	if (!w) return null;
	try {
		return privFromDer(open(kek, "dev:" + uid, Buffer.from(w, B64)));
	} catch {
		return null;
	}
}
export const publicKeyOf = (rec) => pubFromRaw(Buffer.from(rec.pub, B64));
/** Does this private key belong to this record? (a wrong unwrap can't pass AES-GCM, but be sure) */
export const matches = (rec, priv) => rawPub(crypto.createPublicKey(priv)).toString(B64) === rec.pub;

// ---------- rows ----------

/**
 * Seals and opens stored rows. One per server; the store calls `sealRow` / `openRow`.
 * Account users are registered by their sessions: `setAccount(uid, rec)` when loaded (public key only),
 * `unlock(uid, priv)` while a device is connected, `lock(uid)` when the last one leaves.
 */
export class HistoryCrypto {
	constructor({ mode = "off", serverKey = null, keyStore = null } = {}) {
		this.mode = mode;
		this.server = serverKey; // { key, kid }
		this.oldServerKeys = new Map(); // kid -> key (a replaced key file, while rows still use it)
		this.accounts = new Map(); // uid -> { pub, priv, write: {kid,key}, kids: Map }
		this.keyStore = keyStore; // { put(uid, kid, sealedB64), get(uid, kid) }
	}
	account(uid) {
		return this.accounts.get(uid) || null;
	}
	setAccount(uid, rec) {
		if (!rec?.pub) return this.accounts.delete(uid);
		const a = this.accounts.get(uid);
		if (a && a.pubB64 === rec.pub) return;
		this.accounts.set(uid, { pubB64: rec.pub, pub: publicKeyOf(rec), priv: null, write: null, kids: new Map() });
	}
	unlocked(uid) {
		return !!this.accounts.get(uid)?.priv;
	}
	unlock(uid, priv) {
		const a = this.accounts.get(uid);
		if (!a) return false;
		a.priv = priv;
		// A fresh write key for this unlock, sealed to the public key so it can be found again later
		const key = crypto.randomBytes(32);
		const kid = crypto.randomBytes(6).toString("hex");
		this.keyStore?.put(uid, kid, sealTo(a.pub, "kid:" + uid + ":" + kid, key).toString(B64));
		a.write = { kid, key };
		a.kids.set(kid, key);
		return true;
	}
	lock(uid) {
		const a = this.accounts.get(uid);
		if (!a) return;
		a.priv = null;
		a.write = null;
		a.kids.clear();
	}
	/** Which encoding a new row for `uid` gets right now. */
	target(uid) {
		if (this.mode === "off") return ENC.PLAIN;
		if (this.mode === "account" && this.accounts.has(uid)) return ENC.ACCOUNT;
		return ENC.SERVER;
	}
	/** Seal a row (`plain`: the JSON string). Returns { enc, data }; data is a string for the `data` column. */
	sealRow(uid, aad, plain, enc = this.target(uid)) {
		const buf = Buffer.from(plain);
		if (enc === ENC.SERVER) {
			if (!this.server) throw new Error("no history key");
			return { enc, data: `s1.${this.server.kid}:` + seal(this.server.key, aad, buf).toString(B64) };
		}
		if (enc === ENC.ACCOUNT) {
			const a = this.accounts.get(uid);
			if (!a) throw new Error("no account key");
			if (a.write) return { enc, data: `k1.${a.write.kid}:` + seal(a.write.key, aad, buf).toString(B64) };
			return { enc, data: "e1:" + sealTo(a.pub, aad, buf).toString(B64) };
		}
		return { enc: ENC.PLAIN, data: plain };
	}
	/** Open a row's `data`. Returns the JSON string, or null when the key isn't available (locked). */
	openRow(uid, aad, data) {
		if (!data || data[0] === "{") return data;
		const colon = data.indexOf(":");
		const head = data.slice(0, colon);
		const body = Buffer.from(data.slice(colon + 1), B64);
		if (head.startsWith("s1.")) {
			const kid = head.slice(3);
			const key = this.server?.kid === kid ? this.server.key : this.oldServerKeys.get(kid);
			return key ? open(key, aad, body).toString() : null;
		}
		const a = this.accounts.get(uid);
		if (head.startsWith("k1.")) {
			const kid = head.slice(3);
			let key = a?.kids.get(kid);
			if (!key && a?.priv) {
				const sealed = this.keyStore?.get(uid, kid);
				if (!sealed) return null;
				key = openWith(a.priv, a.pub, "kid:" + uid + ":" + kid, Buffer.from(sealed, B64));
				a.kids.set(kid, key);
			}
			return key ? open(key, aad, body).toString() : null;
		}
		if (head === "e1") return a?.priv ? openWith(a.priv, a.pub, aad, body).toString() : null;
		throw new Error("unknown history encoding " + head.slice(0, 8));
	}
	/** Is a stored `data` value in the encoding we'd write now (so the converter can leave it alone)? */
	current(uid, data, enc) {
		const want = this.target(uid);
		if (enc !== want) return false;
		if (enc === ENC.SERVER) return data.startsWith(`s1.${this.server?.kid}:`);
		if (enc === ENC.ACCOUNT) return data.startsWith("k1.") || !this.unlocked(uid); // e1 rows are re-sealed once unlocked
		return true;
	}
}

/** Is this stored value one of the encrypted forms (rather than JSON)? */
export const isSealed = (s) => /^(s1\.|k1\.|e1:)/.test(s);
export const rowAad = (uid, net, mid) => `${uid}\0${net}\0${mid}`;
