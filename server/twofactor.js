// Sign-in codes (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds — what authenticator apps expect) and recovery codes.
import crypto from "node:crypto";
import { hashToken } from "./auth.js";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(buf) {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of buf) {
		value = ((value << 8) | byte) & 0xffff;
		bits += 8;
		while (bits >= 5) {
			out += B32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits) out += B32[(value << (5 - bits)) & 31];
	return out;
}

export function unbase32(text) {
	let bits = 0;
	let value = 0;
	const out = [];
	for (const c of String(text).toUpperCase().replace(/[^A-Z2-7]/g, "")) {
		value = ((value << 5) | B32.indexOf(c)) & 0xffff;
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 255);
			bits -= 8;
		}
	}
	return Buffer.from(out);
}

export const newTotpSecret = () => base32(crypto.randomBytes(20));

export function totpAt(secret, step) {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const h = crypto.createHmac("sha1", unbase32(secret)).update(counter).digest();
	const o = h[h.length - 1] & 15;
	return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The time step the code belongs to, or null. One step either side for clock drift; never one already used. */
export function checkTotp(secret, code, lastStep = 0, now = Date.now()) {
	const given = Buffer.from(String(code || "").replace(/\s/g, ""));
	if (given.length !== 6) return null;
	const step = Math.floor(now / 30_000);
	for (const s of [step, step - 1, step + 1]) {
		if (s > lastStep && crypto.timingSafeEqual(given, Buffer.from(totpAt(secret, s)))) return s;
	}
	return null;
}

const normal = (code) => String(code || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function newRecoveryCodes(n = 10) {
	const codes = Array.from({ length: n }, () => base32(crypto.randomBytes(7)).slice(0, 10).toLowerCase().replace(/^(.{5})/, "$1-"));
	return { codes, hashes: codes.map((c) => hashToken(normal(c))) };
}

/**
 * Check a code against an account's second factor and mark it used (the caller saves).
 * Returns "totp", "recovery" or null.
 */
export function useSecondFactor(totp, code, now = Date.now()) {
	const step = checkTotp(totp.secret, code, totp.lastStep, now);
	if (step) {
		totp.lastStep = step;
		return "totp";
	}
	const i = (totp.recovery || []).indexOf(hashToken(normal(code)));
	if (i === -1) return null;
	totp.recovery.splice(i, 1);
	return "recovery";
}
