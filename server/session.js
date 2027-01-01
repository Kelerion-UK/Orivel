// One logged-in Orivel user: their networks, settings and attached browser sockets.
import fs from "node:fs";
import { compileHider, compileHighlighter, normalizeRules, normalizeExceptions, rulesFromWords } from "./highlight.js";
import { isQuiet, normalizeQuiet } from "./quiet.js";
import { accountMessage } from "./account.js";
import path from "node:path";
import { Network } from "./network.js";
import { addonRequest } from "./addons.js";
import { handleCommand, COMMANDS } from "./commands.js";
import { debounce, rateOk, deviceLabel } from "./util.js";
import { callsReady, iceFor, relaySignal } from "./calls.js";
import { assignFolder, cleanName } from "./textlog.js";
import * as HX from "./history-crypto.js";
import { verifyPassword } from "./auth.js";

/** The "allowed to call me" list: { net: network id, nick } pairs, no duplicates, capped. */
export function normalizeCallAllow(input) {
	if (!Array.isArray(input)) return [];
	const seen = new Set();
	const out = [];
	for (const e of input) {
		const net = typeof e?.net === "string" ? e.net.slice(0, 64) : "";
		const nick = typeof e?.nick === "string" ? e.nick.trim().slice(0, 64) : "";
		const key = net + "\0" + nick.toLowerCase();
		if (!net || !nick || /[\s,]/.test(nick) || seen.has(key)) continue;
		seen.add(key);
		out.push({ net, nick });
	}
	return out.slice(0, 500);
}

export const DEFAULT_SETTINGS = {
	highlightNick: true, // your own nick highlights
	highlightRules: [], // see server/highlight.js
	highlightExceptions: [], // nick masks whose messages never highlight (bots, services)
	callAllow: [], // [{ net, nick }]: people who may ring you when "Voice calls" is set to people you've allowed
	hideRules: [], // same shape as highlightRules: a line that matches is never shown (or stored)
	autoAway: false, // off by default: it sets/clears AWAY every time the last tab closes/opens
	awayMessage: "",
	quitMessage: "", // empty = the server's default (config "quitMessage")
	partMessage: "", // empty = the server's default (config "partMessage")
	sendTyping: true,
	noticesToServer: true,
	dmRequests: false, // first-time DMs wait under "Message requests" without notifying
	whoisOpensQuery: true, // "/whois nick" opens a conversation with them
	pushEnabled: true, // Web Push to subscribed devices when no Orivel tab is visible
	pushPreview: true, // include the message text (it's end-to-end encrypted to the device)
	quietHours: { on: false, from: "22:00", to: "07:00", tz: "" }, // server/quiet.js
	// Free-form client preferences synced across devices (theme, layout, custom themes…)
	client: {},
};

const INITIAL_MESSAGES = 80;

// Typed-line history (like ~/.bash_history), per window: users/<name>.history, one JSON entry per
// line, {"b": "<window id>", "t": "<text>"}. Lines from before 1.4.40 are plain JSON strings: they
// load with no window (b: null), so ↑ doesn't bring them back anywhere, but Clear still removes them.
const HISTORY_MAX = 3000; // in all windows together
// Encrypted history ("account" mode): how long the key stays in memory after the last window closes
const HISTORY_LOCK_GRACE_MS = 2 * 60_000;
const SIDE = ["saved", "drafts"];
// Never kept: lines that carry passwords
// NickServ commands that take a password (Anope and Atheme). Other NickServ lines (INFO, GLIST, ALIST,
// STATUS…) are kept, so ↑ works for them; AuthServ and Q are dropped entirely.
const NS_SECRET = String.raw`(identify|id|login|register|group|ghost|recover|regain|release|setpass|resetpass|confirm|verify|drop)\b|(sa)?set\s+(\S+\s+)?pass(word)?\b`;
const HISTORY_SECRET = new RegExp(
	String.raw`^\/(oper|pass|identify|authserv|as|q|sasl)\b` +
		String.raw`|^\/(ns|nickserv)\s+(` + NS_SECRET + ")" +
		String.raw`|^\/(msg|query|quote|raw)\s+(nickserv|ns)\s+:?(` + NS_SECRET + ")" +
		String.raw`|^\/(msg|query|quote|raw)\s+(authserv|q@cserve\S*|q)\b` +
		String.raw`|^\/(quote|raw)\s+(pass|oper|authenticate)\b` +
		String.raw`|^\/(?!me\b)\S+.*\b(identify|register|ghost|recover|regain|release|setpass)\s+\S`,
	"i",
);
/** One stored history line: {b: window id or null, t: text}. Old plain strings have no window. */
function historyEntry(x) {
	if (x && typeof x === "object" && typeof x.t === "string") return { b: x.b == null ? null : String(x.b), t: x.t };
	return { b: null, t: String(x) };
}

export function historyIsSecret(line) {
	return HISTORY_SECRET.test(String(line).trim());
}

// What guests (the public web chat) can't do: change networks, keep push subscriptions, store themes.
/** How long a message must stay unread, while you're using Orivel elsewhere, before other devices get a silent push. */
const quietDelay = () => Number((process.env.ORIVEL_QUIET_PUSH_MS || process.env.LUMEN_QUIET_PUSH_MS)) || 8000;

const GUEST_BLOCKED = new Set(["network-add", "network-edit", "network-remove", "network-order", "push-subscribe", "push-diag", "push-test", "push-sound", "sessions", "session-signout", "uploads", "upload-delete", "theme-save", "theme-delete", "metadata-set-all", "call-ice", "call-signal", "account", "save-message", "saved"]);

/** The old built-in default; treated as "not set" so the configured default applies. */
const OLD_QUIT = "Lumen — a modern IRC client"; // the default quit text before the rename (and before config quitMessage)

export class UserSession {
	/** Quit/part text: guests always get the configured one; users their own, else the configured default. */
	quitText(explicit) {
		const c = this.server.config;
		// guests: the configured text, or one from Orivel itself (e.g. "updating") — never their own
		if (this.guest) return explicit || c.guest?.quitMessage || c.quitMessage || "Web chat closed";
		const own = this.settings.quitMessage;
		return explicit || (own && own !== OLD_QUIT ? own : "") || c.quitMessage || (c.name ? this.server.appName() : "Orivel — a modern IRC client");
	}
	partText(explicit) {
		const c = this.server.config;
		if (this.guest) return c.guest?.partMessage || c.partMessage || "Leaving"; // never their own
		const own = this.settings.partMessage;
		return explicit || (own && own !== "Leaving" ? own : "") || c.partMessage || "Leaving";
	}

	/**
	 * Guests: may this action run now? `max` per `ms` for each kind of action, so a stranger can't
	 * make Orivel flood the IRC server or fill memory. Account users are never limited.
	 */
	guestAllow(kind, max, ms) {
		if (!this.guest) return true;
		return rateOk((this.guestRates ||= new Map()), kind, max, ms);
	}

	/**
	 * Connect a network. Guests get 5 (re)connects per 10 minutes, however they ask (button or
	 * /connect): every connection comes from Orivel's own address, and an IRC server throttling that
	 * address would lock out everyone. Returns an error message, or null.
	 */
	connectNetwork(net) {
		if (this.guest && !this.guestAllow("connect", 5, 600_000)) return "Too many reconnects — wait a few minutes.";
		net.connect();
		return null;
	}

	/** `opts.data` / `opts.store`: an in-memory session (guests) instead of a user file. */
	constructor(server, username, file, opts = {}) {
		this.server = server;
		this.username = username;
		this.file = file;
		this.store = opts.store || server.store;
		this.sockets = new Set();
		this.networks = new Map();
		const data = file ? JSON.parse(fs.readFileSync(file, "utf8")) : opts.data;
		this.data = data;
		this.openSideData();
		this.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
		this.migrateSettings();
		// Settings from before highlight rules: the old comma-separated words become whole-word rules
		if (Array.isArray(this.settings.highlightWords)) {
			if (!this.settings.highlightRules?.length) this.settings.highlightRules = rulesFromWords(this.settings.highlightWords);
			delete this.settings.highlightWords;
		}
		this.rebuildHighlighter();
		this.saveSoon = debounce(() => this.save(), 2000);
		this.historyFile = file ? file.replace(/\.json$/, ".history") : null;
		this.inputHistory = this.loadHistory();
		for (const cfg of data.networks || []) {
			const net = new Network(this, cfg);
			this.networks.set(net.id, net);
		}
		this.ready = true;
		this.savedMtime = file ? fs.statSync(file).mtimeMs : 0;
	}

	start() {
		for (const net of this.networks.values()) if (net.config.autoconnect) net.connect();
	}

	stop() {
		for (const net of this.networks.values()) net.disconnect(this.server.shutdownMessage || "Server shutting down");
		this.save();
	}

	save() {
		if (!this.ready) return;
		const data = {
			...this.data,
			settings: this.settings,
			networks: [...this.networks.values()].map((n) => n.toJSON()),
		};
		this.data = data;
		const tmp = this.file + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(this.sealSideData(data), null, "\t"), { mode: 0o600 });
		fs.renameSync(tmp, this.file);
		this.savedMtime = fs.statSync(this.file).mtimeMs;
	}

	/** Disconnect every browser tab (e.g. after a password change); they fall back to the login screen. */
	kickSockets(reason = "signed out") {
		for (const ws of this.sockets) ws.close(4001, reason);
	}

	hasClients() {
		return this.sockets.size > 0;
	}

	/** One-time changes to saved settings when a default changes. */
	migrateSettings() {
		const s = this.settings;
		if (!s.migrated?.awayOff) {
			// Auto-away used to be on by default: everyone starts with it off once; switch it back on in Settings.
			s.autoAway = false;
			s.migrated = { ...(s.migrated || {}), awayOff: true };
			this.dirtySettings = true;
		}
	}

	/** After a hot update: apply migrations to sessions that were already loaded. */
	hotUpgrade() {
		this.sealedSide ??= {};
		this.migrateSettings();
		// History from before per-window history (plain strings): no window
		if (this.inputHistory?.some((h) => typeof h === "string")) this.inputHistory = this.inputHistory.map(historyEntry);
		this.clearOldAutoAway();
		if (this.dirtySettings) {
			this.dirtySettings = false;
			this.save();
		}
	}

	/**
	 * Once: clear the away status the old auto-away default left set on IRC (it outlives the
	 * setting being switched off). Only while someone's actually here.
	 */
	clearOldAutoAway() {
		if (this.settings.migrated?.awayCleared || !this.sockets.size) return;
		let any = false;
		for (const n of this.networks.values()) {
			if (n.conn?.registered) {
				n.conn.raw("AWAY", []);
				any = true;
			}
		}
		if (any) {
			this.settings.migrated = { ...(this.settings.migrated || {}), awayCleared: true };
			this.save();
		}
	}

	// ---------- encrypted history (history-crypto.js) ----------
	// Besides the message database, a user's saved messages, drafts and typed-line history hold message text:
	// with encryption on they're sealed the same way (in memory they stay plain). If they can't be opened (an
	// account key that isn't unlocked), they're kept sealed and untouched until it is.

	openSide(name, sealed) {
		const hc = this.server.historyCrypto;
		if (!hc) return null;
		try {
			return hc.openRow(this.username, `${this.username}\0side\0${name}`, sealed);
		} catch {
			return null;
		}
	}
	sealSide(name, plain) {
		const hc = this.server.historyCrypto;
		if (!hc || hc.mode === "off" || this.guest || !this.file) return plain;
		return hc.sealRow(this.username, `${this.username}\0side\0${name}`, plain).data;
	}
	openSideData() {
		this.server.historyCrypto?.setAccount(this.username, this.data.historyKey);
		this.sealedSide = {};
		this.sideLocked = false;
		for (const name of SIDE) {
			const v = this.data[name];
			if (typeof v !== "string") continue;
			const plain = this.openSide(name, v);
			if (plain == null) {
				this.sideLocked = true;
				this.sealedSide[name] = v;
				this.data[name] = name === "saved" ? [] : {};
			} else this.data[name] = JSON.parse(plain);
		}
	}
	sealSideData(data) {
		const out = { ...data };
		for (const name of SIDE) {
			if (this.sealedSide?.[name] !== undefined) out[name] = this.sealedSide[name];
			else if (out[name] && Object.keys(out[name]).length) {
				const sealed = this.sealSide(name, JSON.stringify(out[name]));
				if (sealed !== JSON.stringify(out[name])) out[name] = sealed;
			}
		}
		return out;
	}

	/** null, "enrol" (account mode, no key yet: the password creates one) or "locked" (the key isn't unlocked). */
	historyLockState() {
		const hc = this.server.historyCrypto;
		if (!hc || !this.file) return null;
		const rec = this.data.historyKey;
		if (hc.mode === "account" && !rec) return "enrol";
		if (rec && !hc.unlocked(this.username) && (hc.mode === "account" || this.sideLocked || this.inputLocked || this.store.hasEncrypted?.())) return "locked";
		return null;
	}

	/** A window connected: its sign-in may unlock the history key, or get its own copy of an unlocked one. */
	historyDevice(ws) {
		const hc = this.server.historyCrypto;
		const rec = this.data.historyKey;
		if (!hc || !rec || !ws.historyKek || !ws.tokenHash) return;
		if (!hc.unlocked(this.username)) {
			const priv = HX.unwrapWithDevice(rec, this.username, ws.historyKek, ws.tokenHash);
			if (priv && HX.matches(rec, priv)) this.historyUnlocked(priv);
		} else if (!rec.devices?.[ws.tokenHash]) {
			HX.addDeviceWrap(rec, this.username, hc.account(this.username).priv, ws.historyKek, ws.tokenHash);
			this.save();
		}
	}

	/**
	 * The password was given (sign-in, or the unlock prompt): create the key (account mode, first time),
	 * or unlock it with this or an earlier password, and give this browser its own copy.
	 * One at a time per account: two first sign-ins at once would each create a key, and rows sealed
	 * under the one that lost could never be opened again. The second now finds the first's key.
	 */
	historyWithPassword(password, opts) {
		const run = (this.historyPasswordQueue || Promise.resolve()).then(() => this.historyWithPasswordNow(password, opts));
		this.historyPasswordQueue = run.catch(() => {});
		return run;
	}

	async historyWithPasswordNow(password, { kek = null, tokenHash = null } = {}) {
		const hc = this.server.historyCrypto;
		if (!hc || !this.file) return { ok: true };
		const uid = this.username;
		let rec = this.data.historyKey;
		if (!rec) {
			if (hc.mode !== "account") return { ok: true };
			// A key made from a mistyped password could never be opened again
			if (!verifyPassword(password, this.data.password)) return { ok: false, error: "Wrong password" };
			const { rec: r, priv } = await HX.enrol(uid, password, kek, tokenHash);
			this.data.historyKey = r;
			hc.setAccount(uid, r);
			this.store.noteTodo(uid, 0); // everything stored so far gets this key
			this.save();
			this.historyUnlocked(priv);
			console.log(`[history] ${uid}: history key created`);
			return { ok: true, enrolled: true };
		}
		const mem = hc.account(uid)?.priv;
		const found = await HX.unwrapWithPassword(rec, uid, password);
		const priv = mem || found?.priv;
		if (!priv || !HX.matches(rec, priv)) return { ok: false, error: "That password doesn't unlock your history" };
		// The current password must always open it (after an admin reset only an earlier one might)
		if (found?.index !== 0 && verifyPassword(password, this.data.password)) await HX.addPasswordWrap(rec, uid, priv, password, { keepOld: true });
		if (kek && tokenHash) HX.addDeviceWrap(rec, uid, priv, kek, tokenHash);
		this.pruneDeviceWraps();
		this.save();
		if (!mem) this.historyUnlocked(priv);
		return { ok: true };
	}

	async historyUnlockWithPassword(password, ws) {
		const now = Date.now();
		this.unlockTries = (this.unlockTries || []).filter((t) => now - t < 10 * 60_000);
		if (this.unlockTries.length >= 10) return { ok: false, error: "Too many attempts, try again later" };
		this.unlockTries.push(now);
		return this.historyWithPassword(password, { kek: ws.historyKek, tokenHash: ws.tokenHash });
	}

	historyUnlocked(priv) {
		const hc = this.server.historyCrypto;
		hc.unlock(this.username, priv);
		clearTimeout(this.historyLockTimer);
		if (this.sideLocked) {
			const now = { saved: this.data.saved, drafts: this.data.drafts };
			const sealed = this.sealedSide;
			this.sealedSide = {};
			this.sideLocked = false;
			for (const name of SIDE) {
				if (sealed[name] === undefined) continue;
				const plain = this.openSide(name, sealed[name]);
				if (plain == null) continue;
				const old = JSON.parse(plain);
				this.data[name] = name === "drafts" ? { ...old, ...(now.drafts || {}) } : old;
			}
			this.save();
		}
		if (this.inputLocked) this.inputHistory = this.loadHistory();
		// Reactions, edits and deletions that arrived for messages we couldn't read
		for (const { net, op } of this.store.takeOps?.(this.username) || []) this.networks.get(net)?.replayHistoryOp(op);
		const todo = this.store.todo?.(this.username);
		if (todo !== null && todo !== undefined) this.server.historyConvertSoon?.(todo);
		// Unlocked with no window open (a sign-in whose page never connected, or an unlock that finished
		// after the last one closed): nothing would ever detach, so start the countdown now
		if (!this.sockets.size) this.armHistoryLock();
	}

	armHistoryLock() {
		clearTimeout(this.historyLockTimer);
		const grace = Number(this.server.config.history?.lockAfterSeconds);
		this.historyLockTimer = setTimeout(() => this.historyLock(), Number.isFinite(grace) && grace >= 0 ? grace * 1000 : HISTORY_LOCK_GRACE_MS);
		this.historyLockTimer.unref?.();
	}

	/** Forget the key (the last window closed a while ago), and what was decrypted with it. */
	historyLock() {
		const hc = this.server.historyCrypto;
		if (this.sockets.size || !hc?.unlocked(this.username)) return;
		if (hc.mode === "account" && this.file) {
			this.save(); // sealed while the key is still here
			for (const name of SIDE) {
				const v = this.data[name];
				if (v && Object.keys(v).length) this.sealedSide[name] = this.sealSide(name, JSON.stringify(v));
				this.data[name] = name === "saved" ? [] : {};
			}
			this.sideLocked = Object.keys(this.sealedSide).length > 0;
			this.inputHistory = [];
			this.inputLocked = true;
		}
		hc.lock(this.username);
	}

	/** Browsers that are no longer signed in lose their copy of the history key. */
	pruneDeviceWraps() {
		const rec = this.data.historyKey;
		if (!rec?.devices) return;
		const live = new Set((this.data.tokens || []).map((t) => t.hash));
		for (const h of Object.keys(rec.devices)) if (!live.has(h)) delete rec.devices[h];
	}

	/** The user changed their password (they gave the old one): re-wrap the key with the new one only. */
	async historyPasswordChanged(oldPassword, newPassword) {
		const rec = this.data.historyKey;
		const hc = this.server.historyCrypto;
		if (!rec || !hc) return;
		const priv = hc.account(this.username)?.priv || (await HX.unwrapWithPassword(rec, this.username, oldPassword))?.priv;
		if (!priv) return console.error(`[history] ${this.username}: password changed but the history key couldn't be re-wrapped`);
		await HX.addPasswordWrap(rec, this.username, priv, newPassword);
		this.pruneDeviceWraps();
		this.save();
	}

	/** Unsent text, kept so it follows you between devices. Never anything carrying a password. */
	setDraft(ws, m) {
		const bufId = String(m.bufId || "").slice(0, 200);
		if (!bufId) return;
		const text = String(m.text || "").slice(0, 4000);
		const drafts = (this.data.drafts ||= {});
		const keep = text && !text.split("\n").some((l) => HISTORY_SECRET.test(l.trim()));
		delete drafts[bufId]; // re-added at the end: the oldest go first
		if (keep) drafts[bufId] = text;
		const ids = Object.keys(drafts);
		for (const id of ids.slice(0, Math.max(0, ids.length - (this.guest ? 20 : 100)))) delete drafts[id];
		if (!this.sideLocked) this.saveSoon(); // locked: the saved drafts can't be read, so don't overwrite them
		for (const other of this.sockets) if (other !== ws && other.readyState === 1) other.send(JSON.stringify({ t: "draft", bufId, text: keep ? text : "" }));
	}

	attach(ws, ip) {
		const wasEmpty = this.sockets.size === 0;
		this.sockets.add(ws);
		clearTimeout(this.historyLockTimer);
		this.historyDevice(ws);
		this.lastIp = ip;
		ws.rawNets = new Set();
		if (wasEmpty && this.settings.autoAway) {
			for (const n of this.networks.values()) if (n.conn?.registered) n.conn.raw("AWAY", []);
		}
		this.send(ws, this.initPayload());
		if (!this.settings.autoAway) this.clearOldAutoAway();
		// A call that came in while no window was open (and pushed a notification to the phone): ring now.
		const pc = this.pendingCall;
		this.pendingCall = null;
		if (pc && pc.until > Date.now()) this.send(ws, pc.msg);
	}

	/** May this person ring you? Same rule as the browser's Settings → Voice calls, so a push never shows a call it would decline. */
	callWelcome(net, from) {
		const who = this.settings.client?.callsFrom || "known";
		if (who === "everyone") return true;
		if (who === "nobody") return false;
		return (this.settings.callAllow || []).some((e) => e.net === net.id && net.fold(e.nick) === net.fold(from));
	}

	/**
	 * A call offer for this user. Open windows get it over the socket. With none open it is kept for a minute (the
	 * first window to connect rings), and phones with notifications get a push, unless a window is on screen.
	 */
	callIncoming(net, from, account, signal, ringSeconds = 45) {
		const msg = { t: "call-signal", netId: net.id, from, account, signal, ring: ringSeconds }; // the browser rings as long as the caller waits
		const video = /^m=video /m.test(signal.sdp || "");
		if (!this.sockets.size && this.callWelcome(net, from)) this.pendingCall = { msg, until: Date.now() + ringSeconds * 1000 };
		this.broadcast(msg);
		const now = Date.now();
		if (!(this.data.push || []).length || this.settings.pushEnabled === false || isQuiet(this.settings.quietHours) || !this.callWelcome(net, from)) return;
		if ([...this.sockets].some((ws) => this.inUse(ws, now))) return; // the window in use shows its own call bar
		const named = this.settings.pushPreview !== false;
		(this.callPushed ||= new Set()).add(signal.id);
		if (this.callPushed.size > 20) this.callPushed.delete(this.callPushed.values().next().value);
		this.server.push?.(this, {
			title: named ? (video ? `${from} is video calling` : `${from} is calling`) : "Incoming call",
			body: video ? "Open Orivel to answer the video call" : "Open Orivel to answer",
			tag: "orivel-call",
			call: true,
			bufId: net.getBuffer?.(from)?.id || null,
			network: net.config?.name,
			time: now,
		}, { urgency: "high", ttl: ringSeconds });
	}

	/** The call with this id is answered, declined or over: nothing left to ring, and take the notification down. */
	callSettled(id) {
		if (this.pendingCall?.msg.signal.id === id) this.pendingCall = null;
		if (this.callPushed?.delete(id) && (this.data.push || []).length) this.server.push?.(this, { type: "read", tag: "orivel-call", badge: this.badgeCount(), visible: { title: "Call ended", body: "", tag: "orivel-call", silent: true, badge: this.badgeCount() } }, { urgency: "normal", ttl: 60 });
	}

	detach(ws) {
		this.sockets.delete(ws);
		// lastUsed is set when a window connects: one left open for weeks was in use all that time
		const t = ws.tokenHash && (this.data.tokens || []).find((x) => x.hash === ws.tokenHash);
		if (t) {
			const stale = Date.now() - (t.lastUsed || 0) > 5 * 60_000;
			t.lastUsed = Date.now();
			if (stale) this.save();
		}
		// The last window closed: forget the history key (after a moment, so a reload doesn't need it again)
		if (this.sockets.size === 0 && this.server.historyCrypto?.unlocked(this.username)) this.armHistoryLock();
		if (this.sockets.size === 0 && this.settings.autoAway) {
			for (const n of this.networks.values()) if (n.conn?.registered) n.conn.raw("AWAY", [this.settings.awayMessage || "Away"]);
		}
	}

	send(ws, obj) {
		if (ws.readyState === 1) ws.send(JSON.stringify(obj));
	}

	/** A window connected with this sign-in: note when and from where, for Settings → Signed-in devices. */
	tokenUsed(hash, ip, agent) {
		const t = (this.data.tokens || []).find((x) => x.hash === hash);
		if (!t) return;
		const now = Date.now();
		const changed = t.lastIp !== ip;
		t.lastIp = ip;
		if (agent) t.agent = String(agent).slice(0, 200); // browsers update themselves
		if (changed || !t.lastUsed || now - t.lastUsed > 5 * 60_000) {
			t.lastUsed = now;
			this.save();
		} else t.lastUsed = now;
	}

	/** Sign-ins unused for longer than idleMs. A window open now counts as use. */
	idleTokens(idleMs, now = Date.now()) {
		if (!idleMs) return [];
		const live = new Set([...this.sockets].map((w) => w.tokenHash));
		const idle = [];
		for (const t of this.data.tokens || []) {
			if (live.has(t.hash)) continue;
			const at = t.lastUsed || t.created;
			if (!at) t.created = now; // recorded before sign-ins had dates: start counting now
			else if (now - at > idleMs) idle.push(t.hash);
		}
		return idle;
	}

	sessionList(current) {
		const live = new Set([...this.sockets].map((w) => w.tokenHash));
		return (this.data.tokens || [])
			.map((t) => ({
				id: t.hash.slice(0, 16),
				device: deviceLabel(t.agent),
				ip: t.lastIp || t.ip || "",
				created: t.created || 0,
				lastUsed: live.has(t.hash) ? Date.now() : t.lastUsed || t.created || 0,
				online: live.has(t.hash),
				current: t.hash === current,
			}))
			.sort((a, b) => b.current - a.current || b.lastUsed - a.lastUsed);
	}

	/**
	 * A push subscription belongs to the sign-in that made it: once that sign-in is gone (admin sign-out,
	 * password change, an older sign-in dropped), the device stops getting message previews. Subscriptions
	 * made before they recorded their sign-in have no `token` and are kept. Returns whether any went.
	 */
	prunePush() {
		const live = new Set((this.data.tokens || []).map((t) => t.hash));
		const before = (this.data.push || []).length;
		this.data.push = (this.data.push || []).filter((x) => !x.token || live.has(x.token));
		if (this.data.push.length === before) return false;
		this.pushDevicesChanged();
		return true;
	}

	/** Signing a device out ends its sign-in, closes its windows and stops its pushes. */
	signOutTokens(hashes, reason = "signed out") {
		const gone = new Set(hashes.filter(Boolean));
		if (!gone.size) return 0;
		const before = (this.data.tokens || []).length;
		this.data.tokens = (this.data.tokens || []).filter((t) => !gone.has(t.hash));
		this.pruneDeviceWraps();
		const pushBefore = (this.data.push || []).length;
		this.data.push = (this.data.push || []).filter((x) => !gone.has(x.token));
		this.save();
		for (const ws of this.sockets) if (gone.has(ws.tokenHash)) ws.close(4001, reason);
		if (this.data.push.length !== pushBefore) this.pushDevicesChanged();
		return before - this.data.tokens.length;
	}

	/** Files this account uploaded (not avatars), newest last; the list is capped, the files aren't. */
	uploadAdded(u) {
		const list = (this.data.uploads ||= []);
		list.push(u);
		if (list.length > 1000) list.splice(0, list.length - 1000);
		this.save();
	}

	/** This account's uploads that still exist (expired or deleted ones drop off), newest first. */
	uploadList() {
		const list = this.data.uploads || [];
		const live = list.filter((u) => fs.existsSync(path.join(this.server.uploadsDir, u.id)));
		if (live.length !== list.length) {
			this.data.uploads = live;
			this.save();
		}
		return live.map((u) => ({ ...u, path: `/uploads/${u.id}/${encodeURIComponent(u.name)}` })).reverse();
	}

	/** Window layouts (tiled, floating) for this user: config "layouts": true for everyone, or
	 *  "registered" for account users and guests logged in to their NickServ account. */
	layoutsAllowed() {
		const v = this.server.config.layouts;
		if (v === true) return true;
		if (v !== "registered") return false;
		return !this.guest || [...this.networks.values()].some((n) => n.guestAccount?.());
	}

	/** Tell open pages when that changes (a guest logs in or out, or the config is reloaded). */
	layoutsChanged() {
		const now = this.layoutsAllowed();
		if (now === this.layoutsSent) return;
		this.layoutsSent = now;
		this.broadcast({ t: "layouts", allowed: now });
	}

	pushDeviceList() {
		return (this.data.push || []).map((x) => ({ endpoint: x.endpoint, device: x.device, added: x.added }));
	}

	/** Every open window shows which devices get pushes, so a removed one doesn't still look switched on. */
	pushDevicesChanged() {
		this.broadcast({ t: "push-devices", list: this.pushDeviceList() });
	}

	broadcast(obj) {
		if (!this.sockets.size) return;
		const s = JSON.stringify(obj);
		for (const ws of this.sockets) if (ws.readyState === 1) ws.send(s);
	}

	raw(netId, dir, line) {
		// The raw log (and the "Capabilities & raw log" window) is for IRC operators only.
		if (!this.networks.get(netId)?.oper) return;
		for (const ws of this.sockets) {
			if (ws.rawNets?.has(netId) && ws.readyState === 1) ws.send(JSON.stringify({ t: "raw", netId, dir, line, time: Date.now() }));
		}
	}

	/** Append a stored message to the network's text log (if text logs are enabled). */
	textLog(net, bufKey, msg) {
		const tl = this.server.textlog;
		if (!tl) return;
		const had = net.config.logFolder;
		const folder = assignFolder(net, [...this.networks.values()]);
		if (!had) this.save();
		tl.write(this.username, folder, bufKey, msg);
	}

	/**
	 * "Remove <network> and delete its logs?": its text-log folder goes with its history, also while text logs are
	 * off (encrypted history leaves the old ones). Kept if another of this account's networks logs there, or if
	 * the account's name isn't its own log folder name (".x" and "_x" both write to "_x").
	 */
	removeLogFolder(net) {
		const folder = net.config.logFolder;
		if (!folder || cleanName(this.username) !== this.username) return;
		if ([...this.networks.values()].some((n) => n !== net && n.config.logFolder === folder)) return;
		this.server.textlog?.closeAll();
		const root = path.resolve(this.server.home, this.server.config.logs?.dir || "logs");
		fs.rmSync(path.join(root, this.username, cleanName(folder)), { recursive: true, force: true });
	}

	/** Change a network's log folder, moving the existing folder so there's still exactly one. */
	setLogFolder(net, wanted) {
		const name = cleanName(String(wanted).replace(/\s+/g, "-"));
		if (name === net.config.logFolder) return;
		if ([...this.networks.values()].some((n) => n !== net && n.config.logFolder === name)) throw new Error(`Another network already logs to "${name}"`);
		const tl = this.server.textlog;
		if (tl && net.config.logFolder) {
			const from = tl.dirFor(this.username, net.config.logFolder);
			const to = tl.dirFor(this.username, name);
			tl.closeAll();
			if (fs.existsSync(from)) {
				if (fs.existsSync(to)) throw new Error(`Folder "${name}" already exists`);
				fs.renameSync(from, to);
			}
		}
		net.config.logFolder = name;
		this.save();
	}

	/** Switch the browser that typed a command to a buffer (e.g. after /query or /join). */
	focus(buf, ws) {
		const msg = { t: "focus", bufId: buf.id };
		if (ws) this.send(ws, msg);
	}

	/**
	 * A highlight or DM arrived. A window you're using notifies by itself; when there's none (phone
	 * asleep, tab closed, or only a background window on another device), send a Web Push to this
	 * user's subscribed devices.
	 */
	notifyHighlight(net, buf, msg, { quiet = false } = {}) {
		const subs = this.data.push || [];
		if (!subs.length || this.settings.pushEnabled === false || isQuiet(this.settings.quietHours)) return;
		// Someone is using Orivel right now (on screen, focused, and heard from lately): that window
		// notifies by itself. "Lately" matters: a phone tab frozen while visible never says it was hidden.
		// When one is, the other devices still get it, silently (no sound or buzz), so a phone's launcher
		// dot matches what's unread; reading it there takes it down again (pushRead). Wait a moment first:
		// if it's read straight away (you're looking at that conversation), nobody needs telling.
		const now = Date.now();
		if (!quiet && [...this.sockets].some((ws) => this.inUse(ws, now))) {
			(this.quietTimers ||= new Map());
			if (this.quietTimers.has(buf.id)) return; // one is already waiting for this conversation
			this.quietTimers.set(buf.id, setTimeout(() => {
				this.quietTimers.delete(buf.id);
				if (!buf.unread && !buf.highlights) return this.server.debugLog?.("push", `[push] ${this.username}: not sent, read on the window in use`);
				this.notifyHighlight(net, buf, msg, { quiet: true });
			}, quietDelay()));
			return;
		}
		this.pushThrottle ||= new Map();
		const last = this.pushThrottle.get(buf.id) || 0;
		const pending = (this.pushPending ||= new Map());
		pending.set(buf.id, (pending.get(buf.id) || 0) + 1);
		if (now - last < 15_000) return; // one per conversation every 15s; the next one says how many
		this.pushThrottle.set(buf.id, now);
		const count = pending.get(buf.id);
		pending.delete(buf.id);
		const plain = String(msg.text || "").replace(/[\x02\x1d\x1f\x1e\x11\x16\x0f]|\x03\d{0,2}(,\d{1,2})?|\x04[0-9a-f]{0,6}(,[0-9a-f]{1,6})?/gi, "");
		const who = msg.nick || net.config.name;
		const title = buf.type === "query" ? who : `${who} in ${buf.name}`;
		const body = this.settings.pushPreview === false ? "New message" : (msg.type === "action" ? `* ${who} ` : "") + plain.slice(0, 240) + (count > 1 ? `  (+${count - 1} more)` : "");
		(this.pushedBufs ||= new Set()).add(buf.id);
		this.server.push?.(this, { title, body, bufId: buf.id, tag: buf.id, network: net.config.name, time: msg.time, badge: this.badgeCount(), ...(quiet ? { silent: true } : {}) }, quiet ? { urgency: "normal" } : {});
	}

	/**
	 * A conversation that caused a push has been read (here or on another device): tell the devices,
	 * so they take its notification down (and with it Android's launcher dot) and update the badge.
	 * Only for conversations that were pushed, because browsers frown on pushes that show nothing.
	 */
	pushRead(buf, by) {
		if (buf.unread || buf.highlights) return;
		this.pushPending?.delete(buf.id);
		this.pushThrottle?.delete(buf.id); // the next message here pushes straight away
		if (!this.pushedBufs?.delete(buf.id)) return;
		this.server.debugLog?.("push", `[push] ${this.username}: ${buf.name} read by ${by || "this server"}, clearing it on other devices`);
		this.server.push?.(this, { type: "read", tag: buf.id, badge: this.badgeCount() }, { urgency: "normal" });
	}

	/** A window counts as in use if it says it's visible and focused, and has said so in the last 90s. */
	inUse(ws, now = Date.now()) {
		return !ws.hidden && ws.focused !== false && now - (ws.seenAt || 0) < 90_000;
	}

	/** The number on the app icon, as in the tab title: unread DMs plus highlights elsewhere, muted ones left out. */
	badgeCount() {
		let n = 0;
		for (const net of this.networks.values()) for (const b of net.buffers.values()) if (!b.muted && !b.request) n += b.type === "query" ? b.unread || 0 : b.highlights || 0;
		return n;
	}

	rebuildHighlighter() {
		this.hider = compileHider(this.settings.hideRules);
		this.highlighter = compileHighlighter({
			rules: this.settings.highlightRules,
			exceptions: this.settings.highlightExceptions,
			highlightNick: this.settings.highlightNick !== false,
		});
	}

	loadHistory() {
		try {
			const lines = fs.readFileSync(this.historyFile, "utf8").split("\n").filter(Boolean);
			const out = [];
			this.inputLocked = false;
			for (const l of lines.slice(-HISTORY_MAX)) {
				try {
					const plain = HX.isSealed(l) ? this.openSide("input", l) : l; // older files: JSON strings or objects
					if (plain == null) this.inputLocked = true;
					else out.push(historyEntry(JSON.parse(plain)));
				} catch {}
			}
			// Keep the file from growing forever (never while some of it can't be read: it would be lost)
			if (lines.length > HISTORY_MAX * 1.5 && !this.inputLocked) this.rewriteHistory(out);
			return out;
		} catch {
			return [];
		}
	}

	rewriteHistory(list) {
		const tmp = this.historyFile + ".tmp";
		fs.writeFileSync(tmp, list.map((l) => this.sealSide("input", JSON.stringify(l))).join("\n") + (list.length ? "\n" : ""), { mode: 0o600 });
		fs.renameSync(tmp, this.historyFile);
	}

	/** Remember a typed line for ↑ in window `buf`. Returns the entry, or null if it isn't kept. */
	addHistory(line, buf) {
		line = String(line || "").slice(0, 4000);
		buf = buf == null ? null : String(buf).slice(0, 300);
		if (!line.trim() || historyIsSecret(line)) return null;
		// like HISTCONTROL=ignoredups, per window
		const last = this.inputHistory.findLast((h) => h.b === buf);
		if (last?.t === line) return null;
		const entry = { b: buf, t: line };
		this.inputHistory.push(entry);
		if (this.inputHistory.length > HISTORY_MAX) this.inputHistory.splice(0, this.inputHistory.length - HISTORY_MAX);
		try {
			if (this.historyFile) fs.appendFileSync(this.historyFile, this.sealSide("input", JSON.stringify(entry)) + "\n", { mode: 0o600 });
		} catch {}
		return entry;
	}

	initPayload() {
		const networks = [];
		const buffers = [];
		const members = {};
		const messages = {};
		const users = {};
		for (const net of this.networks.values()) {
			networks.push(net.summary());
			for (const b of net.buffers.values()) {
				buffers.push(net.bufferView(b));
				if (b.type === "channel" && b.members.size) members[b.id] = net.membersView(b);
				messages[b.id] = this.store.before(this.username, net.id, b.key, Date.now() + 86400_000, INITIAL_MESSAGES);
			}
			// Query partners' user info (avatars in DMs)
			for (const b of net.buffers.values()) {
				if (b.type === "query") {
					// Always, even for someone we've no record of yet (no shared channel, no message since
					// connecting): their view can still carry an avatar, e.g. another Orivel user's.
					const u = net.getUser(b.name, true);
					members[b.id] = [{ ...net.userView(u), modes: "" }];
				}
			}
			// Notify list: MONITOR's online/offline for people we share no channel or DM with. Without it
			// a reloaded page knew nothing of them, and the whole list looked offline.
			const known = (net.config.notify || []).map((n) => net.getUser(n, false)).filter(Boolean);
			if (known.length) (users[net.id] = known.map((u) => net.userView(u)));
		}
		return {
			t: "init",
			user: this.username,
			settings: this.settings,
			networks,
			buffers,
			members,
			users,
			messages,
			commands: COMMANDS,
			inputHistory: this.inputHistory,
			drafts: Object.fromEntries(Object.entries(this.data.drafts || {})),
			pushDevices: this.pushDeviceList(),
			pushRemoved: this.data.pushRemoved || [],
			server: { ...this.server.publicInfo(), layouts: (this.layoutsSent = this.layoutsAllowed()), ...this.releaseNotice() },
			historyLock: this.guest ? null : this.historyLockState(),
		};
	}

	/** Admins only (config "admins"): a newer Orivel release is out. Nobody else learns the version. */
	releaseNotice() {
		if (!this.server.isAdmin?.(this.username)) return {};
		const u = this.server.updateInfo?.();
		return u?.available ? { newRelease: { version: u.available, page: u.page, auto: u.autoUpdate } } : {};
	}

	findBuffer(netId, bufId) {
		const net = this.networks.get(netId);
		if (!net) return {};
		for (const b of net.buffers.values()) if (b.id === bufId) return { net, buf: b };
		return { net };
	}

	/** The first time this temporary id is sent? Pages send unconfirmed messages again after reconnecting,
	 *  and some of those did arrive the first time. Ids are kept an hour, longer than a page keeps trying. */
	firstSend(tempId) {
		const seen = (this.sentTempIds ??= new Map());
		const now = Date.now();
		if (seen.has(tempId)) return false;
		seen.set(tempId, now);
		for (const [id, at] of seen) {
			if (now - at < 3_600_000 && seen.size <= 1000) break;
			seen.delete(id);
		}
		return true;
	}

	/** Handle a JSON command from a browser socket. */
	async onClientMessage(ws, m) {
		const reply = (obj) => this.send(ws, { ...obj, reqId: m.reqId });
		if (this.guest && GUEST_BLOCKED.has(m.t)) return reply({ ok: false, error: "Not available in guest chat" });
		const { net, buf } = m.netId ? this.findBuffer(m.netId, m.bufId) : {};
		switch (m.t) {
			case "send": {
				if (!net) return;
				const buf = this.findBuffer(m.netId, m.bufId).buf || net.buffers.get("*server*");
				const text = String(m.text || "");
				if (!text.trim()) return;
				if (m.tempId && !this.firstSend(String(m.tempId).slice(0, 40))) return; // a page re-sending after a reconnect: we have it
				if (text[0] === "/" && text[1] !== "/") {
					handleCommand(net, buf, text, { tempId: m.tempId, ws, quiet: !!m.quiet });
					return;
				}
				if (buf.type === "server") {
					handleCommand(net, buf, "/raw " + text);
					return;
				}
				net.sendMessage(buf, text[0] === "/" ? text.slice(1) : text, { replyTo: m.replyTo, tempId: m.tempId });
				net.sendTyping(buf, "done");
				return;
			}
			case "call-ice": {
				if (!callsReady(this.server.config)) return reply({ ok: false, error: "Calls aren't available here" });
				return reply({ ok: true, ...iceFor(this.server.config, this.username) });
			}
			case "call-signal": {
				if (!net || !callsReady(this.server.config)) return reply({ ok: false, error: "Calls aren't available here" });
				const rates = (this.callRates ||= new Map());
				if (!rateOk(rates, "signal", 60, 60_000) || (m.signal?.k === "offer" && !rateOk(rates, "offer:" + net.fold(String(m.to || "")), 3, 60_000))) return reply({ ok: false, error: "Too many calls: wait a minute" });
				const r = relaySignal(this.server, this, net, m.to, m.signal);
				if (r.ok && m.signal?.k !== "offer") for (const other of this.sockets) if (other !== ws && other.readyState === 1) this.send(other, { t: "call-signal", netId: net.id, from: m.to, signal: { id: m.signal.id, k: "taken" } }); // your other tabs stop ringing
				return reply(r);
			}
			case "typing":
				if (net && buf) net.sendTyping(buf, m.state === "paused" ? "paused" : m.state === "done" ? "done" : "active");
				return;
			case "react":
				if (net && buf && m.msgid && m.emoji) net.sendReaction(buf, m.msgid, String(m.emoji).slice(0, 64), !!m.remove);
				return;
			case "hide": {
				// Delete messages from my own history only (other people still have them)
				if (!net || !buf || !Array.isArray(m.msgids) || !m.msgids.length) break;
				const done = this.store.hide(this.username, net.id, buf.key, m.msgids.slice(0, 500).map(String));
				if (done.length) this.broadcast({ t: "msg-hide", netId: net.id, bufId: buf.id, msgids: done });
				break;
			}
			case "network-order": {
				// Rearrange the network list; unknown ids are ignored and missing ones keep their place at the end
				if (!Array.isArray(m.ids)) break;
				const order = [...new Set(m.ids.map(String))].filter((id) => this.networks.has(id));
				for (const id of this.networks.keys()) if (!order.includes(id)) order.push(id);
				this.networks = new Map(order.map((id) => [id, this.networks.get(id)]));
				this.save();
				this.broadcast({ t: "network-order", ids: order });
				break;
			}
			case "history-add": {
				// Other open tabs (and devices) get it too, for the same window
				const entry = this.addHistory(m.text, m.bufId);
				if (entry) this.broadcast({ t: "history-add", text: entry.t, bufId: entry.b });
				return;
			}
			case "edit": {
				// Edit one of your own messages: for you and other Orivel users on this IRC network.
				const net = this.networks.get(m.netId);
				if (!net) return reply({ ok: false, error: "No such network" });
				// Line breaks stay: a multi-line message (draft/multiline) is stored with "\n" between its lines
				const text = String(m.text ?? "").replace(/\r\n?/g, "\n").replace(/[\0\r]/g, "").trim();
				if (!text) return reply({ ok: false, error: "A message can't be edited to nothing — use Delete instead" });
				if (Buffer.byteLength(text) > 2000) return reply({ ok: false, error: "That's too long" });
				return reply(net.editOwn(m.msgid, text));
			}
			case "visibility":
				ws.hidden = !!m.hidden;
				if (typeof m.tz === "string" && m.tz.length < 64) this.browserTz = m.tz; // the window's time zone (add-ons may use it)
				ws.seenAt = Date.now();
				if (typeof m.focused === "boolean") ws.focused = m.focused; // older clients don't say: treated as in use
				return;
			case "push-subscribe": {
				const sub = m.sub || {};
				if (typeof sub.endpoint !== "string" || !sub.keys?.p256dh || !sub.keys?.auth || sub.endpoint.length > 2000) return reply({ ok: false, error: "bad subscription" });
				try {
					await this.server.checkPushEndpoint(sub.endpoint);
				} catch (e) {
					return reply({ ok: false, error: e.message });
				}
				const list = (this.data.push || []).filter((x) => x.endpoint !== sub.endpoint);
				list.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 100) }, device: String(m.device || "").slice(0, 120), added: Date.now(), ...(ws.tokenHash ? { token: ws.tokenHash } : {}), ...(m.sound === false ? { noSound: true } : {}) });
				this.data.push = list.slice(-10);
				this.save();
				console.log(`[push] ${this.username}: subscribed ${String(m.device || "a device").slice(0, 60)} (${new URL(sub.endpoint).host})`);
				this.pushDevicesChanged();
				return reply({ ok: true, devices: this.data.push.length });
			}
			case "push-sound": {
				// Per device: this device's Sound switch decides whether its pushes make a sound.
				const sub = (this.data.push || []).find((x) => x.endpoint === m.endpoint);
				if (!sub) return reply({ ok: false, error: "This device isn't subscribed" });
				if (m.on) delete sub.noSound;
				else sub.noSound = true;
				this.save();
				return reply({ ok: true });
			}
			case "push-diag": {
				// What a device found on connecting (its permission, its subscription, what it did): no secrets,
				// only the endpoint's last 8 characters.
				const s = (v) => String(v ?? "").replace(/[^\w :.@/+-]/g, "").slice(0, 80);
				if (m.action !== "none" || !m.known) console.log(`[push] ${this.username}: ${s(m.device)} on connect: permission ${s(m.perm)}, wanted ${!!m.wanted}, local …${s(m.local) || "none"}, known ${!!m.known} → ${s(m.action)}`);
				return reply({ ok: true });
			}
			case "push-unsubscribe":
				// Removed from another device's list: remember it, so that device doesn't quietly sign itself up again.
				if (m.remote && typeof m.endpoint === "string" && m.endpoint.length <= 2000) this.data.pushRemoved = [...(this.data.pushRemoved || []).filter((e) => e !== m.endpoint), m.endpoint].slice(-20);
				this.data.push = (this.data.push || []).filter((x) => x.endpoint !== m.endpoint);
				this.save();
				console.log(`[push] ${this.username}: unsubscribed a device`);
				this.pushDevicesChanged();
				return reply({ ok: true, devices: this.data.push.length });
			case "account":
				return reply(await accountMessage(this, ws, m));
			case "sessions":
				return reply({ ok: true, list: this.sessionList(ws.tokenHash) });
			case "uploads":
				return reply({ ok: true, list: this.uploadList() });
			case "upload-delete": {
				// Only uploads this account made: the id must be in its own list
				const ids = new Set(m.id === "all" ? (this.data.uploads || []).map((u) => u.id) : [String(m.id || "")]);
				const mine = (this.data.uploads || []).filter((u) => ids.has(u.id));
				for (const u of mine) this.server.deleteUpload(u.id);
				return reply({ ok: true, removed: mine.length, list: this.uploadList() });
			}
			case "session-signout": {
				const all = (this.data.tokens || []).map((t) => t.hash);
				const hashes = m.id === "others" ? all.filter((h) => h !== ws.tokenHash) : all.filter((h) => h !== ws.tokenHash && h.slice(0, 16) === String(m.id || ""));
				const n = this.signOutTokens(hashes, "signed out from another device");
				if (n) console.log(`[auth] ${this.username}: signed out ${n} other device${n === 1 ? "" : "s"}`);
				return reply({ ok: true, removed: n, list: this.sessionList(ws.tokenHash) });
			}
			case "push-test": {
				const subs = (this.data.push || []).filter((x) => !m.endpoint || x.endpoint === m.endpoint);
				if (!subs.length) return reply({ ok: false, error: "This device isn't subscribed" });
				const r = await this.server.push(this, { title: this.server.appName?.() || "Orivel", body: "Notifications work on this device ✓", tag: "orivel-test" }, { force: true, only: m.endpoint });
				return reply({ ok: r.some((x) => x.status >= 200 && x.status < 300), results: r });
			}
			case "draft":
				return this.setDraft(ws, m);
			case "history-unlock": {
				if (this.guest) return;
				const r = await this.historyUnlockWithPassword(String(m.password || ""), ws);
				return reply(r);
			}
			case "history-clear":
				this.inputHistory = [];
				try {
					this.rewriteHistory([]);
				} catch {}
				this.broadcast({ t: "history-clear" });
				return;
			case "reply-lookup": {
				// The message a reply points at, when it isn't loaded in the window (our history, then the server's)
				if (!net || !buf || !m.msgid) return reply({ msg: null });
				return net.lookupMessage(buf, m.msgid).then(reply, () => reply({ msg: null }));
			}
			case "delete-check": {
				// How many other people on this Orivel server have a copy that "Delete for Orivel users" would remove?
				if (!net || !buf || !m.msgid) return reply({ count: 0 });
				const r = this.server.peerDelete(net, buf, String(m.msgid), { dryRun: true });
				return reply({ count: r.applied });
			}
			case "redact": {
				if (!net || !buf || !m.msgid) return;
				const r = net.redact(buf, m.msgid, m.reason);
				if (r?.ok) {
					// Say what actually happened, so it's clear who still sees the message
					const n = r.applied;
					let text = n ? `Deleted for you and ${n} other Orivel connection${n === 1 ? "" : "s"} on this server` : "Deleted for you";
					if (!r.candidates) text += ` — nobody else on this Orivel server is connected to this network`;
					else if (r.missing === r.candidates) text += ` — nobody else on this Orivel server has a copy of it`;
					if (r.refused) text += ` (${r.refused} skipped: they saw it from a different nick or account)`;
					reply({ t: "notice", text });
				}
				return;
			}
			case "markread":
				if (net && buf) net.setRead(buf, Math.min(Number(m.time) || Date.now(), Date.now() + 5000), { by: `an Orivel window (${ws.hidden ? "hidden" : "visible"}, ${ws.focused === false ? "not focused" : ws.focused ? "focused" : "focus unknown"}, ${String(ws.ua || "").slice(0, 40)})` });
				return;
			case "history": {
				if (!net || !buf) return reply({ t: "history", messages: [], more: false });
				const before = Number(m.before) || Date.now();
				let messages = this.store.before(this.username, net.id, buf.key, before, 100);
				if (messages.length < 100) {
					const oldest = messages[0]?.time ?? before;
					const n = await net.fetchOlderHistory(buf, oldest);
					if (n > 0) messages = this.store.before(this.username, net.id, buf.key, before, 100);
				}
				reply({ t: "history", netId: net.id, bufId: buf.id, messages, more: messages.length >= 50 || (!!net.conn?.chathistoryCap && !net.clearedAt(buf.key)) });
				return;
			}
			case "open": {
				if (!net || !m.name) return;
				const isChan = net.conn?.isChannel(m.name) ?? /^[#&]/.test(m.name);
				if (isChan) handleCommand(net, net.buffers.get("*server*"), "/join " + m.name);
				else {
					const error = net.guestNewBufferError(String(m.name));
					if (error) return reply({ t: "error", error });
					const b = net.ensureBuffer(m.name, "query");
					reply({ t: "opened", bufId: b.id });
					if (net.conn?.registered && net.features().chathistory) net.fetchLatestHistory(b);
				}
				return;
			}
			case "buffer-clear":
				if (!net || !buf) return;
				if (this.guestAllow?.("clear", 10, 60_000) === false) return reply({ t: "error", error: "You're doing that too quickly — wait a moment" });
				net.clearHistory(buf);
				return;
			case "close":
				if (net && buf) handleCommand(net, buf, "/close");
				return;
			case "close-queries": {
				// Bulk-close DMs on one network (netId) or all networks.
				const targets = net ? [net] : [...this.networks.values()];
				const opts = {
					olderThanDays: Math.max(0, Number(m.olderThanDays) || 0),
					keepPinned: m.keepPinned !== false,
					keepUnread: m.keepUnread !== false,
					dryRun: !!m.dryRun,
				};
				let count = 0;
				for (const n of targets) count += n.closeQueries(opts).count;
				reply({ t: "close-queries", count, dryRun: opts.dryRun });
				return;
			}
			case "past-dms": {
				if (this.guest) return reply({ t: "past-dms" });
				// Asked twice at once (two tabs): one look through the history answers both
				this.listingDMs ||= this.pastDMs().finally(() => (this.listingDMs = null));
				return reply({ t: "past-dms", list: await this.listingDMs });
			}
			case "buffer-order":
				if (net) net.setBufferOrder(m.keys);
				return;
			case "buffer-flag":
				if (net && buf && m.flag === "request" && !m.value) return net.acceptRequest(buf);
				if (net && buf && ["muted", "pinned", "notifyAll"].includes(m.flag)) net.setBufferFlag(buf, m.flag, m.value);
				return;
			case "network-add": {
				const cfg = this.server.sanitizeNetworkConfig(m.config || {});
				const n = new Network(this, cfg);
				this.networks.set(n.id, n);
				this.save();
				this.broadcast({ t: "network", network: n.summary() });
				for (const b of n.buffers.values()) n.pushBuffer(b);
				n.connect();
				reply({ t: "network-added", netId: n.id });
				return;
			}
			case "network-edit": {
				if (!net) return;
				const cfg = this.server.sanitizeNetworkConfig(m.config || {}, true);
				if (cfg.logFolder) {
					try {
						this.setLogFolder(net, cfg.logFolder);
					} catch (e) {
						reply({ t: "error", error: e.message });
					}
					delete cfg.logFolder;
				}
				// Only reconnect when something that affects the IRC connection actually changed.
				const CONNECTION_KEYS = ["host", "port", "tls", "rejectUnauthorized", "password", "nick", "username", "realname", "sasl", "clientCert"];
				const before = JSON.stringify(CONNECTION_KEYS.map((k) => net.config[k]));
				net.updateConfig(cfg);
				const changed = before !== JSON.stringify(CONNECTION_KEYS.map((k) => net.config[k]));
				if (m.reconnect && changed) {
					net.disconnect("Reconnecting");
					net.connectSoon(500);
				}
				return;
			}
			case "network-remove":
				if (!net) return;
				net.removed = true; // what still arrives (the "Disconnected." when the socket closes) isn't stored or logged
				net.disconnect();
				this.networks.delete(net.id);
				this.store.deleteNetwork(this.username, net.id);
				this.removeLogFolder(net);
				this.save();
				this.broadcast({ t: "network-remove", netId: net.id });
				return;
			case "network-connect": {
				const error = net && this.connectNetwork(net);
				if (error) return reply({ t: "error", error });
				return;
			}
			case "network-disconnect":
				if (net) net.disconnect(this.guest ? undefined : m.message);
				return;
			case "metadata-set":
				if (net && m.key) net.setMetadata(String(m.key), m.value ? String(m.value) : "", m.target || "*");
				return;
			case "metadata-set-all":
				// Set a key on every network (e.g. avatar everywhere)
				for (const n of this.networks.values()) n.setMetadata(String(m.key), m.value ? String(m.value) : "");
				return;
			case "whois":
				if (net && m.nick) net.whois(String(m.nick));
				return;
			case "notify-add":
			case "notify-remove": {
				// The "Notify list" window. /notify does the same from the message box.
				if (!net) return reply({ ok: false, error: "No such network" });
				const nick = String(m.nick || "").trim();
				const error = m.t === "notify-add" ? net.notifyAdd(nick) : net.notifyRemove(nick);
				return reply(error ? { ok: false, error } : { ok: true });
			}
			case "addon":
				if (!net) return reply({ ok: false, error: "No such network" });
				return reply(await addonRequest({ net, session: this, m }));
			case "chanlist":
				if (net) net.listChannels(m.filter);
				return;
			case "raw-subscribe":
				if (!net) return;
				if (m.on) ws.rawNets.add(net.id);
				else ws.rawNets.delete(net.id);
				return;
			case "settings": {
				const s = m.settings || {};
				// Custom themes are managed with theme-save/theme-delete, so a device with a stale
				// copy of the preferences can never wipe themes made on another device.
				const keepThemes = this.settings.client?.customThemes || [];
				const wasAutoAway = !!this.settings.autoAway;
				for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in s) this.settings[k] = s[k];
				this.settings.client = { ...(this.settings.client || {}), customThemes: keepThemes };
				this.settings.highlightRules = normalizeRules(this.settings.highlightRules);
				// Guests get plain word/phrase rules only (no regular expressions run on the server for strangers).
				if (this.guest) this.settings.highlightRules = this.settings.highlightRules.filter((r) => r.match !== "regex").slice(0, 20);
				this.settings.hideRules = normalizeRules(this.settings.hideRules);
				this.settings.quietHours = normalizeQuiet(this.settings.quietHours);
				this.settings.callAllow = normalizeCallAllow(this.settings.callAllow);
				if (this.guest) this.settings.hideRules = this.settings.hideRules.filter((r) => r.match !== "regex").slice(0, 20);
				this.settings.highlightExceptions = normalizeExceptions(this.settings.highlightExceptions);
				this.settings.highlightNick = this.settings.highlightNick !== false;
				this.settings.pushEnabled = this.settings.pushEnabled !== false;
				this.settings.pushPreview = this.settings.pushPreview !== false;
				delete this.settings.highlightWords;
				// Auto-away switched off while nobody's here: don't leave us marked away.
				if (wasAutoAway && !this.settings.autoAway) for (const n of this.networks.values()) if (n.conn?.registered) n.conn.raw("AWAY", []);
				this.rebuildHighlighter();
				this.save();
				this.broadcast({ t: "settings", settings: this.settings });
				return;
			}
			case "theme-save": {
				const t = m.theme;
				const size = JSON.stringify(t || {}).length;
				if (!t || typeof t !== "object" || !t.id || !t.name || typeof t.colors !== "object") return reply({ t: "error", error: "That isn't a valid theme" });
				if (size > 300_000) return reply({ t: "error", error: "Theme is too large (wallpapers should be links, not embedded images)" });
				const client = (this.settings.client ||= {});
				const list = Array.isArray(client.customThemes) ? client.customThemes : [];
				const i = list.findIndex((x) => x.id === t.id);
				if (i === -1) {
					if (list.length >= 100) return reply({ t: "error", error: "You already have 100 custom themes" });
					list.push(t);
				} else list[i] = t;
				client.customThemes = list;
				this.save();
				this.broadcast({ t: "settings", settings: this.settings });
				reply({ t: "theme-saved", id: t.id });
				return;
			}
			case "theme-delete": {
				const client = (this.settings.client ||= {});
				client.customThemes = (client.customThemes || []).filter((x) => x.id !== m.id);
				this.save();
				this.broadcast({ t: "settings", settings: this.settings });
				return;
			}
			case "search": {
				// Typing on asks again: the search for what you'd typed before then stops
				const run = (ws.searchRun = Number(m.run) || 0);
				// Older results, as you scroll: from where the last page ended
				const at = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
				const before = at(m.before?.id) ? { id: m.before.id } : at(m.before?.time) ? { time: m.before.time, skip: Math.min(at(m.before.skip), 5000) } : null;
				const { results, complete, next } = await this.store.searchParts(this.username, {
					query: m.query,
					net: m.netId,
					buf: buf?.key,
					limit: 200,
					part: ["text", "names"].includes(m.part) ? m.part : null,
					before,
					stale: () => ws.searchRun !== run || ws.readyState !== 1,
				});
				reply({ t: "search", complete, next, results: this.decorateResults(this.ownRows(results)) });
				return;
			}
			case "channel-info": {
				if (!net || !buf || buf.type !== "channel" || !net.conn?.registered) return reply({ ok: false, error: "Not connected" });
				if (this.guestAllow?.("chaninfo", 10, 60_000) === false) return reply({ ok: false, error: "You're doing that too quickly — wait a moment" });
				const lists = {};
				for (const mode of net.listModes()) lists[mode] = await net.channelList(buf, mode);
				net.conn?.raw("MODE", [buf.name]); // current modes: the answer updates the window
				return reply({ ok: true, lists, flags: (net.conn?.isupport.get("CHANMODES") || ",k,l,imnst").split(",")[3] || "", topicMax: Number(net.conn?.isupport.get("TOPICLEN")) || 390 });
			}
			case "links": {
				// Paged: 200 at a time, older pages by time (the client asks again as you scroll).
				const rows = await this.store.withLinks(this.username, { net: m.netId, buf: buf?.key, limit: 200, before: Math.max(0, Number(m.before) || 0) });
				return reply({ t: "links", more: rows.length === 200, results: this.decorateResults(this.ownRows(rows)) });
			}
			case "history-from":
				if (!net || !buf) return reply({ t: "history-from", results: [] });
				return reply({ t: "history-from", results: this.decorateResults(this.store.from(this.username, net.id, buf.key, Number(m.time) || 0)) });
			case "save-message":
				if (!net || !buf) return reply({ ok: false });
				return reply(this.saveMessage(net, buf, String(m.msgid || ""), m.on !== false));
			case "saved":
				return reply({ t: "saved", results: this.decorateResults(this.savedMessages()) });
			case "mentions":
				reply({ t: "mentions", results: this.decorateResults(this.ownRows(await this.store.mentions(this.username, 200))) });
				return;
			case "context": {
				// Messages around a given one (jumping to a search result), or with `dir` the 100 before or after a time
				// (filling in what that jump left out). `start` / `end`: there are none before / after these.
				if (!net || !buf) return;
				const at = Number(m.time) || 0;
				const older = m.dir === "after" ? [] : this.store.before(this.username, net.id, buf.key, at + 1, m.dir ? 100 : 60);
				const newer = m.dir === "before" ? [] : this.store.after(this.username, net.id, buf.key, m.dir ? at : at + 1, m.dir ? 100 : 40);
				reply({ t: "context", netId: net.id, bufId: buf.id, messages: [...older, ...newer], start: m.dir !== "after" && older.length < (m.dir ? 100 : 60), end: m.dir !== "before" && newer.length < (m.dir ? 100 : 40) });
				return;
			}
			case "ping":
				reply({ t: "pong" });
				return;
		}
	}

	/** Keep (or drop) a copy of a message you want to find again. The copy is taken from your own history. */
	saveMessage(net, buf, msgid, on) {
		if (this.sideLocked) return { ok: false, error: "Your history is locked: enter your password first" };
		const list = (this.data.saved || []).filter((x) => !(x.net === net.id && x.msg.id === msgid));
		if (on) {
			const found = this.store.get(this.username, net.id, msgid);
			if (!found || found.locked || found.msg.type === "hidden" || found.msg.redacted) return { ok: false, error: "That message can't be saved" };
			list.push({ net: net.id, buf: buf.key, msg: found.msg });
		}
		this.data.saved = list.slice(-500);
		this.save();
		return { ok: true };
	}

	/** Newest first. One deleted since (by you or for everyone) goes; one merely cleared or aged out stays. */
	savedMessages() {
		const kept = (this.data.saved || []).filter((x) => {
			const now = this.store.get(this.username, x.net, x.msg.id)?.msg;
			return !now || (now.type !== "hidden" && !now.redacted);
		});
		if (kept.length !== (this.data.saved || []).length && !this.sideLocked) {
			this.data.saved = kept;
			this.save();
		}
		return [...kept].reverse();
	}

	/** Everyone there's a direct message history with, open or closed, on every network. */
	async pastDMs() {
		const list = [];
		for (const n of [...this.networks.values()]) {
			const isDM = (key) => key !== "*server*" && !(n.conn?.isChannel(key) ?? /^[#&]/.test(key));
			for (const { key, nicks, ...c } of await this.store.conversations(this.username, n.id, isDM)) {
				// Stored under the folded nick: shown as they write it
				list.push({ netId: n.id, name: n.buffers.get(key)?.name || nicks.find((x) => n.fold(x) === key) || key, ...c });
			}
		}
		return list;
	}

	/** Rows from the history store that belong to this account's networks. History is keyed by username, so
	 *  rows can outlive their networks: an account deleted without --purge, then a new one with the same name. */
	ownRows(rows) {
		return rows.filter((r) => this.networks.has(r.net));
	}

	decorateResults(results) {
		return results.map((r) => {
			const net = this.networks.get(r.net);
			const b = net?.buffers.get(r.buf);
			return { netId: r.net, network: net?.config.name, bufId: b?.id || `${r.net}/${r.buf}`, buffer: b?.name || r.buf, msg: r.msg };
		});
	}

	static create(dir, username, passwordHash) {
		const file = path.join(dir, `${username}.json`);
		if (fs.existsSync(file)) throw new Error("User already exists");
		fs.writeFileSync(file, JSON.stringify({ password: passwordHash, networks: [], settings: {} }, null, "\t"), { mode: 0o600 });
		return file;
	}
}
