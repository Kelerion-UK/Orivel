import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { base32, totpAt, checkTotp, newRecoveryCodes, useSecondFactor } from "../server/twofactor.js";
import { verifyRegistration, verifyAssertion, makeChallenge, checkChallenge } from "../server/webauthn.js";
import { accountMessage, secondFactor, passkeyChallenge, passkeyLogin } from "../server/account.js";
import { hashPassword, verifyPassword } from "../server/auth.js";

const b64 = (b) => Buffer.from(b).toString("base64url");
const sha = (b) => crypto.createHash("sha256").update(b).digest();

test("TOTP matches the RFC 6238 test vectors and refuses a reused code", () => {
	const secret = base32(Buffer.from("12345678901234567890"));
	assert.equal(totpAt(secret, Math.floor(59 / 30)), "287082");
	assert.equal(totpAt(secret, Math.floor(1111111109 / 30)), "081804");
	assert.equal(totpAt(secret, Math.floor(20000000000 / 30)), "353130");
	const now = 59_000;
	const step = checkTotp(secret, "287 082", 0, now);
	assert.equal(step, 1);
	assert.equal(checkTotp(secret, "287082", step, now), null);
	assert.equal(checkTotp(secret, "000000", 0, now), null);
});

test("recovery codes work once each", () => {
	const { codes, hashes } = newRecoveryCodes(3);
	const totp = { secret: base32(crypto.randomBytes(20)), recovery: hashes };
	assert.equal(useSecondFactor(totp, codes[1].toUpperCase()), "recovery");
	assert.equal(useSecondFactor(totp, codes[1]), null);
	assert.equal(totp.recovery.length, 2);
});

// A software passkey: what a browser and authenticator send.
function authenticator(rpId, origin) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
	const id = crypto.randomBytes(16);
	let count = 0;
	const data = (flags, extra = Buffer.alloc(0), at) => {
		const c = Buffer.alloc(4);
		c.writeUInt32BE(at ?? ++count);
		return Buffer.concat([sha(Buffer.from(rpId)), Buffer.from([flags]), c, extra]);
	};
	const client = (type, challenge, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o }));
	return {
		create(challenge) {
			const len = Buffer.from([0, id.length]);
			return { id: b64(id), clientDataJSON: b64(client("webauthn.create", challenge)), authenticatorData: b64(data(0x45, Buffer.concat([Buffer.alloc(16), len, id]))), publicKey: b64(publicKey.export({ format: "der", type: "spki" })), alg: -7 };
		},
		get(challenge, { user = "alice", flags = 0x05, from, counter } = {}) {
			const c = client("webauthn.get", challenge, from);
			const a = data(flags, undefined, counter);
			return { id: b64(id), clientDataJSON: b64(c), authenticatorData: b64(a), signature: b64(crypto.sign("sha256", Buffer.concat([a, sha(c)]), privateKey)), userHandle: b64(user) };
		},
	};
}

test("passkeys: register, sign in, and refuse the wrong site, challenge or an unverified user", () => {
	const origin = "https://chat.example:9001";
	const rp = { origin, rpId: "chat.example" };
	const key = authenticator("chat.example", origin);
	const cred = verifyRegistration(key.create("abc"), { ...rp, challenge: "abc" });
	assert.ok(verifyAssertion(key.get("xyz"), cred, { ...rp, challenge: "xyz" }) > cred.count);
	assert.throws(() => verifyAssertion(key.get("xyz"), cred, { ...rp, challenge: "other" }), /challenge/);
	assert.throws(() => verifyAssertion(key.get("xyz", { from: "https://evil.example" }), cred, { ...rp, challenge: "xyz" }), /origin/);
	assert.throws(() => verifyAssertion(key.get("xyz", { flags: 0x01 }), cred, { ...rp, challenge: "xyz" }), /verify/);
	const bad = key.get("xyz");
	bad.signature = b64(crypto.randomBytes(70));
	assert.throws(() => verifyAssertion(bad, cred, { ...rp, challenge: "xyz" }));
	const secret = crypto.randomBytes(32);
	const ch = makeChallenge(secret, "login");
	assert.equal(checkChallenge(secret, "login", ch), true);
	assert.equal(checkChallenge(secret, "register", ch), false);
	assert.equal(checkChallenge(secret, "login", ch, Date.now() + 600_000), false);
});

function account() {
	const server = { sessions: new Map(), appName: () => "Orivel" };
	const session = { username: "alice", server, data: { password: hashPassword("correct horse"), tokens: [{ hash: "me" }, { hash: "other" }] }, save() {}, signOutTokens(h) {
		this.data.tokens = this.data.tokens.filter((t) => !h.includes(t.hash));
		return h.length;
	} };
	server.sessions.set("alice", session);
	const ws = { tokenHash: "me", origin: "https://chat.example" };
	const call = (action, extra) => accountMessage(session, ws, { action, ...extra });
	return { server, session, ws, call };
}

test("changing the password needs the old one and ends other sign-ins", async () => {
	const { session, call } = account();
	assert.equal((await call("password", { password: "nope", next: "a new long one" })).ok, false);
	assert.equal((await call("password", { password: "correct horse", next: "short" })).ok, false);
	assert.equal((await call("password", { password: "correct horse", next: "a new long one" })).ok, true);
	assert.ok(verifyPassword("a new long one", session.data.password));
	assert.deepEqual(session.data.tokens, [{ hash: "me" }]);
});

test("sign-in codes: off until confirmed, then required, with guessing limited", async () => {
	const { server, session, call } = account();
	const setup = (await call("totp-setup", { password: "correct horse" }));
	assert.equal(secondFactor(server, session), null, "not on until a code is entered");
	const step = Math.floor(Date.now() / 30_000);
	const on = (await call("totp-enable", { code: totpAt(setup.secret, step - 1) }));
	assert.equal(on.ok, true);
	assert.equal(on.codes.length, 10);
	assert.equal(secondFactor(server, session).body.need, "code");
	assert.equal(secondFactor(server, session, totpAt(setup.secret, step)), null);
	for (let i = 0; i < 6; i++) assert.equal(secondFactor(server, session, "000000").status, 401);
	assert.equal(secondFactor(server, session, on.codes[0]).status, 429);
});

test("a registered passkey signs in once per challenge", async () => {
	const { server, call } = account();
	const key = authenticator("chat.example", "https://chat.example");
	const options = (await call("passkey-options", { password: "correct horse" }));
	assert.equal((await call("passkey-add", { credential: key.create(options.challenge), name: "phone" })).passkeys.length, 1);
	const rp = { origin: "https://chat.example", rpId: "chat.example" };
	const r = key.get(passkeyChallenge(server));
	assert.equal(passkeyLogin(server, r, rp).username, "alice");
	assert.throws(() => passkeyLogin(server, r, rp), /try again/);
	assert.throws(() => passkeyLogin(server, key.get(passkeyChallenge(server), { user: "mallory" }), rp), /registered/);
});

test("a passkey whose counter drops back to 0 is refused; one that never counts still works", () => {
	const rp = { rpId: "chat.example", origin: "https://chat.example" };
	const key = authenticator(rp.rpId, rp.origin);
	const cred = verifyRegistration(key.create("reg"), { ...rp, challenge: "reg" });
	cred.count = verifyAssertion(key.get("a"), cred, { ...rp, challenge: "a" });
	assert.ok(cred.count > 0);
	assert.throws(() => verifyAssertion(key.get("b", { counter: 0 }), cred, { ...rp, challenge: "b" }), /copied/, "a real count, then 0");
	const never = { ...cred, count: 0 };
	assert.equal(verifyAssertion(key.get("c", { counter: 0 }), never, { ...rp, challenge: "c" }), 0, "both 0 is normal (synced passkeys)");
});

test("a second window can't replace sign-in codes that are already on", async () => {
	const { session, ws, call } = account();
	const other = { tokenHash: "other", origin: ws.origin };
	const a = await call("totp-setup", { password: "correct horse" });
	const b = await accountMessage(session, other, { action: "totp-setup", password: "correct horse" });
	const step = Math.floor(Date.now() / 30_000);
	assert.equal((await accountMessage(session, other, { action: "totp-enable", code: totpAt(b.secret, step) })).ok, true);
	const late = await call("totp-enable", { code: totpAt(a.secret, step) });
	assert.equal(late.ok, false);
	assert.match(late.error, /already on/);
	assert.equal(session.data.totp.secret, b.secret, "the authenticator in use keeps working");
});
