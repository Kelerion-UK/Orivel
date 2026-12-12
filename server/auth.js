import crypto from "node:crypto";

const N = 16384;
const KEYLEN = 64;

export function hashPassword(password) {
	const salt = crypto.randomBytes(16);
	const hash = crypto.scryptSync(String(password).normalize("NFKC"), salt, KEYLEN, { N, r: 8, p: 1 });
	return `scrypt$${N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password, stored) {
	if (!stored || typeof stored !== "string") return false;
	const [algo, n, saltB64, hashB64] = stored.split("$");
	if (algo !== "scrypt") return false;
	const expected = Buffer.from(hashB64, "base64");
	const actual = crypto.scryptSync(String(password).normalize("NFKC"), Buffer.from(saltB64, "base64"), expected.length, {
		N: parseInt(n, 10),
		r: 8,
		p: 1,
	});
	return crypto.timingSafeEqual(expected, actual);
}

export function newToken() {
	return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(token) {
	return crypto.createHash("sha256").update(token).digest("base64url");
}

/** Very small fixed-window rate limiter keyed by IP. */
/**
 * The key to rate-limit a client address by. IPv6 clients usually control a whole /64, so each address in it
 * would otherwise be a fresh allowance: group them by /64. IPv4 (and IPv4-mapped IPv6) stay as they are.
 */
export function limiterKey(ip) {
	let a = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
	if (!a.includes(":")) return a;
	a = a.split("%")[0];
	const [head, tail = null] = a.split("::");
	const h = head ? head.split(":") : [];
	const t = tail ? tail.split(":") : [];
	const groups = tail === null ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
	return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** A password hash nobody knows, so that an unknown user costs the same time as a wrong password. */
let dummy = null;
export function dummyHash() {
	return (dummy ||= hashPassword(crypto.randomBytes(24).toString("hex")));
}

export class RateLimiter {
	constructor(max, windowMs, maxKeys = 10000) {
		this.max = max;
		this.windowMs = windowMs;
		this.maxKeys = maxKeys;
		this.hits = new Map();
	}
	/** Count an attempt; false once the key is over its allowance. */
	hit(key) {
		const now = Date.now();
		let e = this.hits.get(key);
		if (!e || now - e.start > this.windowMs) e = { start: now, count: 0 };
		e.count++;
		this.hits.delete(key); // re-insert: the Map stays ordered by last use
		this.hits.set(key, e);
		this.trim(now);
		return e.count <= this.max;
	}
	/** Is the key over its allowance, without counting anything? */
	blocked(key) {
		const e = this.hits.get(key);
		return !!e && Date.now() - e.start <= this.windowMs && e.count >= this.max;
	}
	/** Forget the oldest entries (expired ones first), never everyone: emptying the table lets a flood reset every limit. */
	trim(now = Date.now()) {
		const max = this.maxKeys || 10000;
		if (this.hits.size <= max) return;
		for (const [k, e] of this.hits) {
			if (this.hits.size <= max * 0.9) break;
			if (now - e.start > this.windowMs) this.hits.delete(k);
		}
		for (const k of this.hits.keys()) {
			if (this.hits.size <= max * 0.9) break;
			this.hits.delete(k);
		}
	}
}
