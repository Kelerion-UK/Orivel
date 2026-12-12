// Signing in and an account's own security: password, sign-in codes and passkeys.
import crypto from "node:crypto";
import { hashPassword, verifyPassword, RateLimiter } from "./auth.js";
import { newTotpSecret, newRecoveryCodes, checkTotp, useSecondFactor } from "./twofactor.js";
import { ALGORITHMS, makeChallenge, checkChallenge, verifyRegistration, verifyAssertion } from "./webauthn.js";

// Per server (not per process), made on first use so hot updates need nothing.
function state(server) {
	return (server.accountState ||= {
		secret: crypto.randomBytes(32),
		codes: new RateLimiter(6, 15 * 60_000), // wrong sign-in codes, per account: stops guessing from many addresses
		passwords: new RateLimiter(10, 15 * 60_000), // password checks from a signed-in window, per account
		usedChallenges: new Map(), // challenge -> when it can be forgotten
	});
}

/**
 * The second step of a password sign-in. Returns null when it may go ahead, else { status, body } to send.
 * The caller has already checked the password.
 */
export function secondFactor(server, session, code) {
	const totp = session.data.totp;
	if (!totp?.secret) return null;
	if (!code) return { status: 401, body: { error: "Enter the code from your authenticator app", need: "code" } };
	const st = state(server);
	const tries = st.codes.hits.get(session.username);
	if (tries && Date.now() - tries.start <= st.codes.windowMs && tries.count >= st.codes.max) return { status: 429, body: { error: "Too many wrong codes, try again later", need: "code" } };
	const used = useSecondFactor(totp, code);
	if (!used) {
		st.codes.hit(session.username);
		return { status: 401, body: { error: "That code isn't right", need: "code" } };
	}
	st.codes.hits.delete(session.username);
	if (used === "recovery") console.log(`[auth] ${session.username}: signed in with a recovery code (${totp.recovery.length} left)`);
	session.save();
	return null;
}

export function passkeyChallenge(server) {
	return makeChallenge(state(server).secret, "login");
}

/** Sign in with a passkey: returns the session, or throws. */
export function passkeyLogin(server, r, { origin, rpId }) {
	const st = state(server);
	const challenge = JSON.parse(Buffer.from(String(r.clientDataJSON || ""), "base64url").toString("utf8")).challenge;
	if (!checkChallenge(st.secret, "login", challenge) || st.usedChallenges.has(challenge)) throw new Error("That took too long, try again");
	const name = Buffer.from(String(r.userHandle || ""), "base64url").toString("utf8");
	const session = server.sessions.get(name);
	const cred = session?.data.passkeys?.find((k) => k.id === r.id);
	if (!cred) throw new Error("That passkey isn't registered here");
	cred.count = verifyAssertion(r, cred, { challenge, origin, rpId });
	cred.used = Date.now();
	for (const [c, until] of st.usedChallenges) if (until < Date.now()) st.usedChallenges.delete(c);
	st.usedChallenges.set(challenge, Date.now() + 300_000);
	session.save();
	return session;
}

const status = (s) => ({
	ok: true,
	totp: !!s.data.totp?.secret,
	recoveryLeft: s.data.totp?.recovery?.length || 0,
	passkeys: (s.data.passkeys || []).map((k) => ({ id: k.id, name: k.name, added: k.added, used: k.used || null, rpId: k.rpId })),
});

/** WebSocket "account" messages (never available to guests). Anything that changes sign-in asks for the password. */
export async function accountMessage(session, ws, m) {
	const st = state(session.server);
	const fail = (error) => ({ ok: false, error });
	const confirm = () => {
		if (!st.passwords.hit(session.username)) return "Too many attempts, try again later";
		return verifyPassword(String(m.password || ""), session.data.password) ? null : "Wrong password";
	};
	let rpId = "";
	try {
		rpId = new URL(ws.origin).hostname;
	} catch {}

	switch (m.action) {
		case "status":
			return status(session);
		case "password": {
			const wrong = confirm();
			if (wrong) return fail(wrong);
			const next = String(m.next || "");
			if (next.length < 8 || next.length > 200) return fail("Use at least 8 characters");
			session.data.password = hashPassword(next);
			await session.historyPasswordChanged?.(String(m.password || ""), next);
			const others = (session.data.tokens || []).map((t) => t.hash).filter((h) => h !== ws.tokenHash);
			const n = session.signOutTokens(others, "password changed");
			session.save();
			console.log(`[auth] ${session.username}: changed their password (${n} other sign-ins ended)`);
			return { ok: true, signedOut: n };
		}
		case "totp-setup": {
			const wrong = confirm();
			if (wrong) return fail(wrong);
			if (session.data.totp?.secret) return fail("Sign-in codes are already on");
			const secret = newTotpSecret();
			ws.totpPending = secret; // not saved until a code from it is entered
			const issuer = session.server.appName?.() || "Orivel";
			return { ok: true, secret, uri: `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(session.username)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}` };
		}
		case "totp-enable": {
			if (!ws.totpPending) return fail("Start again");
			// Another window may have turned them on since this one started: replacing the secret and the
			// recovery codes would lock out the authenticator that's actually in use
			if (session.data.totp?.secret) {
				ws.totpPending = null;
				return fail("Sign-in codes are already on");
			}
			const step = checkTotp(ws.totpPending, m.code);
			if (!step) return fail("That code isn't right. Check your device's clock.");
			const { codes, hashes } = newRecoveryCodes();
			session.data.totp = { secret: ws.totpPending, lastStep: step, recovery: hashes };
			ws.totpPending = null;
			session.save();
			console.log(`[auth] ${session.username}: turned sign-in codes on`);
			return { ...status(session), codes };
		}
		case "totp-disable": {
			const wrong = confirm();
			if (wrong) return fail(wrong);
			delete session.data.totp;
			session.save();
			console.log(`[auth] ${session.username}: turned sign-in codes off`);
			return status(session);
		}
		case "passkey-options": {
			const wrong = confirm();
			if (wrong) return fail(wrong);
			if (!rpId) return fail("Passkeys aren't available here");
			ws.passkeyChallenge = makeChallenge(st.secret, "register");
			return {
				ok: true,
				challenge: ws.passkeyChallenge,
				rpId,
				rpName: session.server.appName?.() || "Orivel",
				user: { id: Buffer.from(session.username).toString("base64url"), name: session.username },
				algorithms: ALGORITHMS,
				exclude: (session.data.passkeys || []).map((k) => k.id),
			};
		}
		case "passkey-add": {
			const challenge = ws.passkeyChallenge;
			ws.passkeyChallenge = null;
			if (!challenge || !checkChallenge(st.secret, "register", challenge)) return fail("That took too long, try again");
			if ((session.data.passkeys || []).length >= 20) return fail("Remove an old passkey first");
			let cred;
			try {
				cred = verifyRegistration(m.credential || {}, { challenge, origin: ws.origin, rpId });
			} catch (e) {
				return fail("That passkey couldn't be added: " + e.message);
			}
			cred.name = String(m.name || "Passkey").slice(0, 60);
			cred.added = Date.now();
			session.data.passkeys = [...(session.data.passkeys || []).filter((k) => k.id !== cred.id), cred];
			session.save();
			console.log(`[auth] ${session.username}: added a passkey`);
			return status(session);
		}
		case "passkey-remove": {
			const wrong = confirm();
			if (wrong) return fail(wrong);
			session.data.passkeys = (session.data.passkeys || []).filter((k) => k.id !== m.id);
			session.save();
			console.log(`[auth] ${session.username}: removed a passkey`);
			return status(session);
		}
		default:
			return fail("Unknown request");
	}
}
