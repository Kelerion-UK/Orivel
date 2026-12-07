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
export class RateLimiter {
	constructor(max, windowMs) {
		this.max = max;
		this.windowMs = windowMs;
		this.hits = new Map();
	}
	hit(key) {
		const now = Date.now();
		let e = this.hits.get(key);
		if (!e || now - e.start > this.windowMs) e = { start: now, count: 0 };
		e.count++;
		this.hits.set(key, e);
		if (this.hits.size > 10000) this.hits.clear();
		return e.count <= this.max;
	}
}
