// HTTP + WebSocket server.
import http from "node:http";
import { BlockList, isIP } from "node:net";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { MessageStore } from "./storage.js";
import { UserSession } from "./session.js";
import { verifyPassword, newToken, hashToken, RateLimiter, limiterKey, dummyHash } from "./auth.js";
import { secondFactor, passkeyChallenge, passkeyLogin } from "./account.js";
import { getPreview, imageSize } from "./preview.js";
import { startControl, stopControl } from "./control.js";
import { TlsManager } from "./tls.js";
import { TextLogWriter, folderBase, cleanName } from "./textlog.js";
import { rateOk, safeFetch, deviceLabel, setFetchName } from "./util.js";
import { HOT_ABI } from "./abi.js";
import { readUpdateStatus, compareVersions } from "./updater.js";
import { HistoryCrypto, historyMode, loadServerKey, deviceKey } from "./history-crypto.js";
import { GuestSession, guestConfig, ipBucket, ipSite, makeGuestNick } from "./guest.js";
import { Transcriber, sttReady } from "./transcribe.js";
import { callsConfig, callsReady } from "./calls.js";
import { loadVapid, sendPush, checkEndpoint, pushPayload } from "./push.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATIC_DIR = path.join(ROOT, "client", "dist");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".ogg": "audio/ogg",
	".wav": "audio/wav",
	".m4a": "audio/mp4",
	".weba": "audio/webm",
	".txt": "text/plain; charset=utf-8",
	".pdf": "application/pdf",
	".woff2": "font/woff2",
};
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/|text\/plain)/;

export function homeDir() {
	const env = process.env.ORIVEL_HOME || process.env.LUMEN_HOME;
	if (env) return env;
	// Installs from before the rename keep their data where it is (~/.lumen)
	const home = process.env.HOME || ROOT;
	const old = path.join(home, ".lumen");
	return !fs.existsSync(path.join(home, ".orivel")) && fs.existsSync(old) ? old : path.join(home, ".orivel");
}

export function loadConfig(home = homeDir()) {
	const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, "defaults", "config.json"), "utf8"));
	const file = path.join(home, "config.json");
	fs.mkdirSync(path.join(home, "users"), { recursive: true });
	if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(defaults, null, "\t"));
	const user = JSON.parse(fs.readFileSync(file, "utf8"));
	return { ...defaults, ...user, home };
}

/** Width of the small pictures on web page link cards (shown at 64–84px, so sharp on 2x screens too). */
const CARD_THUMB = 320;

/** A file upload's folder (12 random bytes, base64url). Avatars live in "av-…" folders and never match. */
export const UPLOAD_ID = /^[A-Za-z0-9_-]{16}$/;

function avatarId(key, identity) {
	return "av-" + crypto.createHmac("sha256", key).update(identity).digest("base64url").slice(0, 22);
}

export function userNetworkIds(file) {
	try {
		return (JSON.parse(fs.readFileSync(file, "utf8")).networks || []).map((n) => n.id).filter(Boolean);
	} catch {
		return [];
	}
}

/**
 * `orivel del --purge`, besides the history rows: the user's text logs and their networks' avatars (also with
 * Orivel stopped). Uploads aren't recorded against anyone, so they stay. Two names can share a text-log folder
 * (".x" and "_x" both write to "_x"); then it's left alone.
 */
export function purgeUserFiles(home, config, name, netIds = []) {
	const folder = cleanName(name);
	let others = [];
	try {
		others = fs.readdirSync(path.join(home, "users")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter((u) => u !== name && cleanName(u) === folder);
	} catch {}
	if (!others.length) fs.rmSync(path.join(path.resolve(home, config.logs?.dir || "logs"), folder), { recursive: true, force: true });
	let key = null;
	try {
		key = fs.readFileSync(path.join(home, "avatar.key"));
	} catch {}
	if (key) for (const id of netIds) fs.rmSync(path.join(home, "uploads", avatarId(key, `user\0${name}\0${id}`)), { recursive: true, force: true });
	return { logsKept: others };
}

export class OrivelServer {
	constructor(config) {
		this.config = config;
		this.version = VERSION;
		this.hotAbi = HOT_ABI;
		this.codeDir = ROOT;
		this.home = config.home;
		this.usersDir = path.join(this.home, "users");
		this.uploadsDir = path.join(this.home, "uploads");
		fs.mkdirSync(this.uploadsDir, { recursive: true });
		this.store = new MessageStore(path.join(this.home, "messages.sqlite"));
		this.setupHistoryCrypto();
		this.store.buildIndexes(); // at start only, before IRC connects (a hot update never does this)
		this.sessions = new Map(); // username -> UserSession
		this.peerDelete = peerDelete;
		this.peerEdit = peerEdit;
		this.peerMetadata = peerMetadata;
		this.peerMetadataChanged = peerMetadataChanged;
		this.loginLimiter = new RateLimiter(10, 5 * 60_000);
		this.accountLimiter = new RateLimiter(30, 15 * 60_000); // wrong passwords per account name, from anywhere
		this.imgCache = new Map();
		this.startedAt = Date.now();
		this.tls = new TlsManager(this);
		this.setupTextLogs();
	}

	/**
	 * History encryption: config "history": { "encrypt": "off" | "server" | "account", "keyFile": "history.key" }.
	 * Off by default. Read at start only: a change needs a restart. The server key file is made the first time
	 * encryption is turned on, and kept when it's turned off again (to read, and convert back, what it encrypted).
	 */
	setupHistoryCrypto() {
		const mode = historyMode(this.config);
		const asked = this.config.history?.encrypt;
		// A typo must not quietly mean "store everything unencrypted"
		if (asked !== undefined && asked !== false && asked !== mode) throw new Error(`config history.encrypt: "${asked}" isn't "off", "server" or "account"`);
		const file = path.resolve(this.home, this.config.history?.keyFile || "history.key");
		let serverKey = null;
		try {
			const existed = fs.existsSync(file);
			serverKey = loadServerKey(file, { create: mode !== "off" });
			if (serverKey && !existed) console.log(`[history] created ${file}. Keep a copy somewhere safe and apart from your backups: without it the encrypted history can't be read.`);
		} catch (e) {
			if (mode !== "off") throw new Error(`history key: ${e.message} (history.encrypt is on, so Orivel won't store history unencrypted)`);
			console.error(`[history] history key: ${e.message}`);
		}
		if (mode === "off" && !serverKey && !this.store.hasEncrypted()) return (this.historyCrypto = null);
		this.historyCrypto = new HistoryCrypto({ mode, serverKey });
		this.store.setCrypto(this.historyCrypto);
		if (mode !== "off") console.log(`[history] message history is encrypted (${mode === "account" ? "a key per account" : "server key"})`);
	}

	/**
	 * Bring stored rows to the current encryption setting, a slice at a time from row id `from`, so IRC and
	 * browsers carry on. Runs at start (everything), then for new imports and for an account that unlocks.
	 */
	historyConvertSoon(from = 0) {
		if (!this.historyCrypto || this.closing) return;
		this.historyWant = Math.min(this.historyWant ?? Infinity, from);
		if (this.historyConverting) return;
		this.historyConverting = true;
		let cursor = this.historyWant;
		let started = cursor;
		let total = 0;
		let left = 0;
		this.historyWant = Infinity;
		const step = () => {
			if (this.closing) return (this.historyConverting = false);
			let r;
			try {
				r = this.store.convertSlice(cursor);
			} catch (e) {
				this.historyConverting = false;
				return console.error(`[history] converting stored messages: ${e.message}`);
			}
			total += r.changed;
			left += r.left;
			cursor = r.next;
			// Someone unlocked meanwhile and needs rows we've already passed
			if (this.historyWant < cursor) {
				cursor = this.historyWant;
				started = Math.min(started, cursor);
				this.historyWant = Infinity;
				left = 0;
			}
			if (!r.done) return (this.historyTimer = setTimeout(step, 10)).unref?.();
			this.historyConverting = false;
			this.historyConvertedTo = r.next;
			const hc = this.historyCrypto;
			if (!left) {
				for (const u of hc.accounts.keys()) {
					const t = this.store.todo(u);
					if (t !== null && hc.unlocked(u) && t >= started) this.store.clearTodo(u);
				}
				if (hc.mode === "off" && started === 0) this.store.clearEncryptedMark();
			}
			if (total) this.historyConverted(total);
			if (this.historyWant !== Infinity) this.historyConvertSoon(this.historyWant);
		};
		(this.historyTimer = setTimeout(step, 50)).unref?.();
	}

	historyConverted(total) {
		console.log(`[history] ${total} stored message${total === 1 ? "" : "s"} converted to the current encryption setting`);
		if (this.historyCrypto.mode === "off") return;
		// Earlier unencrypted copies can linger in free space of the file until it's rewritten
		let size = Infinity;
		try {
			size = fs.statSync(path.join(this.home, "messages.sqlite")).size;
		} catch {}
		if (size < 200 * 1048576) {
			try {
				this.store.compact();
			} catch (e) {
				console.error(`[history] compacting: ${e.message}`);
			}
		} else console.log('[history] to remove leftover unencrypted copies from this large database, stop Orivel and run "sudo orivel history compact"');
	}

	/** Plain-text logs (in addition to SQLite). Configured by "logs": { "text": true, "dir": "logs" }. */
	setupTextLogs() {
		const cfg = this.config.logs || {};
		const dir = path.resolve(this.home, cfg.dir || "logs");
		// Plain-text logs would undo encrypted history: they stay off while it's on
		const encrypted = !!this.historyCrypto && this.historyCrypto.mode !== "off";
		if (encrypted && cfg.text !== false && !this.textlogOffNoted) {
			this.textlogOffNoted = true;
			console.log("[history] text logs are off while history is encrypted (logs already written are left as they are)");
		}
		if (cfg.text === false || encrypted) {
			this.textlog?.stop();
			this.textlog = null;
		} else if (!this.textlog || this.textlog.root !== dir) {
			this.textlog?.stop();
			this.textlog = new TextLogWriter(dir);
		}
	}

	// ---------- administration (control socket / SIGHUP) ----------

	status() {
		const users = [...this.sessions.values()].map((s) => ({
			name: s.username,
			browsers: s.sockets.size,
			networks: [...s.networks.values()].map((n) => ({ name: n.config.name, status: n.status, nick: n.nick, oper: !!n.oper })),
		}));
		return {
			version: this.version || VERSION,
			pid: process.pid,
			node: process.versions.node,
			codeDir: this.codeDir,
			hotLoads: this.hotLoads || 0,
			guests: this.guestHttp || this.config.accounts === false ? { online: this.guests?.size || 0, memoryMB: +((this.guestStore?.bytes?.() || 0) / 1048576).toFixed(1), port: this.guestHttp?.address?.()?.port || null } : null,
			lastHotLoad: this.lastHotLoad || null,
			security: this.security ? { ok: this.security.ok, at: this.security.at, findings: this.security.findings.filter((f) => f.severity !== "info") } : null,
			update: this.updateInfo(),
			history: this.historyCrypto ? { mode: this.historyCrypto.mode, keyFile: this.historyCrypto.server?.file || null, converting: !!this.historyConverting, unlocked: [...this.historyCrypto.accounts.keys()].filter((u) => this.historyCrypto.unlocked(u)).length, accounts: this.historyCrypto.accounts.size } : null,
			uptime: Math.round((Date.now() - this.startedAt) / 1000),
			listen: this.http?.address(),
			home: this.home,
			memoryMB: Math.round(process.memoryUsage().rss / 1048576),
			https: this.tls.status(),
			textLogs: this.textlog ? this.textlog.root : null,
			users,
		};
	}

	/** What the last release check (the root-run update timer) found. A newer release is "available" until
	 *  this server runs it. */
	updateInfo(file) {
		const st = readUpdateStatus(file);
		if (!st?.lastCheck) return null;
		const running = this.version || VERSION;
		const available = /^\d+\.\d+\.\d+$/.test(st.latest || "") && compareVersions(st.latest, running) > 0 ? st.latest : null;
		const page = /^https:\/\/github\.com\//.test(st.page || "") ? st.page : null;
		return { lastCheck: st.lastCheck, latest: st.latest || null, available, page, error: st.error ? String(st.error).slice(0, 300) : null, autoUpdate: !!st.autoUpdate };
	}

	/** Accounts listed in config "admins" are told about new releases in the web app. */
	isAdmin(name) {
		return Array.isArray(this.config.admins) && this.config.admins.includes(name);
	}

	listUsers() {
		const names = fs.readdirSync(this.usersDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
		return names.map((name) => {
			const s = this.sessions.get(name);
			return { name, loaded: !!s, browsers: s?.sockets.size || 0, networks: s ? s.networks.size : null, sessions: s ? (s.data.tokens || []).length : null };
		});
	}

	/** Guests online now, for `orivel guests`: nick, account, address, how long, channels. */
	listGuests() {
		return [...(this.guests?.values() || [])]
			.map((g) => {
				const net = [...g.networks.values()][0];
				const chans = net ? [...net.buffers.values()].filter((b) => b.type === "channel" && b.joined).map((b) => b.name) : [];
				return {
					nick: net?.nick || "?",
					account: net?.guestAccount?.() || null,
					ip: g.lastIp || "",
					since: g.createdAt || 0,
					connected: !!net?.conn?.registered,
					browsers: g.sockets.size,
					channels: chans,
				};
			})
			.sort((a, b) => a.since - b.since);
	}

	addUser(name, passwordHash) {
		const file = this.userFile(name);
		if (!file) throw new Error("Invalid username (letters, digits, _ . - only)");
		if (fs.existsSync(file) || this.sessions.has(name)) throw new Error(`User ${name} already exists`);
		if (!passwordHash) throw new Error("Missing password");
		UserSession.create(this.usersDir, name, passwordHash);
		const s = new UserSession(this, name, file);
		this.sessions.set(name, s);
		s.start();
		console.log(`[admin] user ${name} added`);
	}

	removeUser(name, { purge = false } = {}) {
		const file = this.userFile(name);
		const s = this.sessions.get(name);
		if (!file || (!s && !fs.existsSync(file))) throw new Error(`No such user ${name}`);
		const netIds = s ? [...s.networks.keys()] : userNetworkIds(file);
		if (s) {
			s.ready = false; // prevent saving after delete
			for (const n of s.networks.values()) n.disconnect("Account removed");
			s.kickSockets("account removed");
			this.sessions.delete(name);
		}
		fs.rmSync(file, { force: true });
		fs.rmSync(file.replace(/\.json$/, ".history"), { force: true });
		if (purge) {
			this.store.deleteUser(name);
			this.textlog?.closeAll();
			purgeUserFiles(this.home, this.config, name, netIds);
		}
		console.log(`[admin] user ${name} removed${purge ? " (history, text logs and avatars purged)" : ""}`);
	}

	/** The admin's way back in for someone locked out: removes sign-in codes and passkeys. */
	resetSecondFactor(name) {
		const s = this.sessions.get(name);
		if (!s) throw new Error(`No such user ${name}`);
		delete s.data.totp;
		delete s.data.passkeys;
		s.save();
		console.log(`[admin] sign-in codes and passkeys removed for ${name}`);
	}

	setPassword(name, passwordHash, { keepSessions = false } = {}) {
		const s = this.sessions.get(name);
		if (!s) throw new Error(`No such user ${name}`);
		s.data.password = passwordHash;
		if (!keepSessions) {
			s.data.tokens = [];
			s.pruneDeviceWraps?.();
			s.prunePush?.();
			s.kickSockets("password changed");
		}
		s.save();
		if (s.data.historyKey) console.log(`[history] ${name}'s own history key still opens only with their previous password${keepSessions ? " or a browser that's still signed in" : ""}; the new one is added the first time it's unlocked.`);
		console.log(`[admin] password changed for ${name}${keepSessions ? "" : " (all sessions signed out)"}`);
	}

	revokeSessions(name) {
		const s = this.sessions.get(name);
		if (!s) throw new Error(`No such user ${name}`);
		const n = (s.data.tokens || []).length;
		s.data.tokens = [];
		s.pruneDeviceWraps?.();
		s.prunePush?.();
		s.kickSockets("signed out by admin");
		s.save();
		return n;
	}

	/** Re-read config.json and the users directory without dropping IRC connections. */
	reload() {
		const report = { config: [], added: [], removed: [], updated: [], warnings: [], tls: null };
		try {
			const fresh = loadConfig(this.home);
			for (const k of ["host", "port"]) {
				if (JSON.stringify(fresh[k]) !== JSON.stringify(this.config[k])) report.warnings.push(`'${k}' changed — restart the service to apply it`);
			}
			const wasHttps = this.tls.enabled;
			for (const [k, v] of Object.entries(fresh)) {
				if (["host", "port", "https", "home"].includes(k)) continue;
				if (JSON.stringify(v) !== JSON.stringify(this.config[k])) {
					this.config[k] = v;
					report.config.push(k);
				}
			}
			if (wasHttps !== this.tls.enabled) report.warnings.push(`HTTPS was turned ${this.tls.enabled ? "on" : "off"} — restart the service to apply it`);
		} catch (e) {
			report.warnings.push("config.json not reloaded: " + e.message);
		}
		// Pick up renewed / replaced certificates and any change to the redirect port.
		if (this.tls.enabled && this.tls.httpsServer) {
			const r = this.tls.reload();
			report.tls = { reloaded: !!r.changed, error: r.error || null, cert: this.tls.info ? { names: this.tls.info.names, validTo: this.tls.info.validTo, daysLeft: this.tls.info.daysLeft } : null };
			if (this.tls.redirectPort !== (this.tls.redirectServer?.port || null)) this.tls.startRedirect();
			if (!this.tls.redirectPort) this.tls.stopRedirect();
		}
		this.syncGuestListener().catch((e) => report.warnings.push(`guest chat: ${e.message}`));
		for (const g of this.guests?.values() || []) g.armAgeTimer?.(); // a changed maxHours applies to guests already here
		for (const s of [...this.sessions.values(), ...(this.guests?.values() || [])]) s.layoutsChanged?.(); // and a changed "layouts"
		const onDisk = new Set(fs.readdirSync(this.usersDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
		for (const name of onDisk) {
			const file = path.join(this.usersDir, name + ".json");
			const s = this.sessions.get(name);
			if (!s) {
				try {
					const ns = new UserSession(this, name, file);
					this.sessions.set(name, ns);
					ns.start();
					report.added.push(name);
				} catch (e) {
					report.warnings.push(`user ${name}: ${e.message}`);
				}
				continue;
			}
			// Edited by hand (or by the CLI while we were stopped)? Adopt password/session changes.
			const mtime = fs.statSync(file).mtimeMs;
			if (mtime > (s.savedMtime || 0) + 1) {
				try {
					const disk = JSON.parse(fs.readFileSync(file, "utf8"));
					if (disk.password !== s.data.password) {
						s.data.password = disk.password;
						s.data.tokens = disk.tokens || [];
						if (s.prunePush?.()) s.save();
						s.kickSockets("password changed");
						report.updated.push(name);
					}
				} catch (e) {
					report.warnings.push(`user ${name}: ${e.message}`);
				}
			}
		}
		for (const name of [...this.sessions.keys()]) {
			if (!onDisk.has(name)) {
				const s = this.sessions.get(name);
				s.ready = false;
				for (const n of s.networks.values()) n.disconnect("Account removed");
				s.kickSockets("account removed");
				this.sessions.delete(name);
				report.removed.push(name);
			}
		}
		this.imgCache.clear();
		if (historyMode(this.config) !== (this.historyCrypto?.mode || "off")) report.warnings.push("'history.encrypt' changed — restart the service to apply it");
		// Re-apply text log settings and reopen log files (friendly to logrotate).
		this.textlog?.closeAll();
		this.setupTextLogs();
		console.log(`[admin] reloaded: ${JSON.stringify(report)}`);
		return report;
	}

	/**
	 * The name people see: config "name" (default "Orivel"). Used in the page title, the installed app's
	 * name, the interface text, the default CTCP VERSION, quit message and real name, and the link-preview
	 * fetcher's User-Agent, so an installation can carry its own name and nothing shows "Orivel".
	 */
	appName() {
		const n = String(this.config.name || "").replace(/[\x00-\x1f<>"]/g, "").trim().slice(0, 40);
		return n || "Orivel";
	}

	/**
	 * The name under the icon when someone installs the web app on a phone or desktop (the web manifest's name):
	 * config "appLabel" if set, otherwise the installation's name. Separate from "name" because that one also
	 * appears on IRC (quit message, real name, CTCP VERSION), where an installation may want something else.
	 */
	appLabel() {
		const n = String(this.config.appLabel || "").replace(/[\x00-\x1f<>"]/g, "").trim().slice(0, 40);
		return n || this.appName();
	}

	publicInfo() {
		return {
			version: VERSION,
			name: this.appName(),
			// AGPL-3.0 section 13: a modified Orivel run as a service must offer its users the source. Set
			// config "sourceUrl" to your version's source and Settings → About links to it (unset: no link).
			sourceUrl: /^https?:\/\//i.test(this.config.sourceUrl || "") ? this.config.sourceUrl : null,
			uploads: !!this.config.uploads?.enabled,
			uploadsMaxAgeDays: Number(this.config.uploads?.maxAgeDays) > 0 ? Number(this.config.uploads.maxAgeDays) : 0,
			uploadMaxMB: this.config.uploads?.maxSizeMB || 25, // the page checks a file against it before sending
			avatarUploads: !!this.config.uploads?.enabled, // guests: see GuestSession.initPayload
			voiceNotes: !!this.config.voiceNotes, // microphone button in the message box (needs uploads; HTTPS in the browser)
			callsVideo: callsReady(this.config) && callsConfig(this.config).video, // video as well (config calls.video)
			calls: callsReady(this.config), // 1:1 voice calls between people on this installation (accounts only)
			speechToText: sttReady(this.config), // voice notes can be turned into text (Settings → Chat); accounts only
			prefetch: !!this.config.prefetch?.enabled,
			mediaMaxMB: this.mediaCapMB(),
			thumbnails: !!this.config.thumbnails,
			lockNetwork: !!this.config.lockNetwork,
			layouts: this.config.layouts === true, // Settings → Appearance → Windows; per user in initPayload ("registered")
			defaultNetwork: this.config.defaultNetwork,
			presets: this.config.lockNetwork ? [] : this.config.presets || [],
			title: this.config.title || null, // name shown top-left and in the tab (default: Orivel; guests: the network's name)
			quitMessage: this.config.quitMessage || "Orivel — a modern IRC client",
			partMessage: this.config.partMessage || "Leaving",
			defaultTheme: this.config.theme?.default || "midnight",
			allowCustomCSS: this.config.theme?.allowCustomCSS !== false,
			vapidPublicKey: this.config.push === false ? null : this.vapidKeys().publicKey,
		};
	}

	avatarUrl(url) {
		if (!url) return null;
		if (!/^https?:\/\//i.test(url)) return null;
		if (url.startsWith(this.publicBase() + "/uploads/")) return url.slice(this.publicBase().length);
		if (this.config.prefetch?.proxyImages) return "/img?url=" + encodeURIComponent(url);
		return url;
	}

	publicBase() {
		if (this.config.publicUrl) return this.config.publicUrl.replace(/\/$/, "");
		const domain = this.config.https?.acme?.enabled && this.config.https.acme.domains?.[0];
		return domain ? `https://${domain}${this.config.port === 443 ? "" : ":" + this.config.port}` : "";
	}

	/**
	 * WEBIRC: tell the IRC server the real user's IP. Always for guests (each is a stranger behind
	 * Orivel's IP); for account users only with "webircAccounts": true, since they stay connected
	 * while away and "their IP" is just wherever they last opened Orivel from.
	 */
	webircFor(net) {
		// One password per IRC server (fallbacks included), or "*" for all of them.
		const w = this.config.webirc || {};
		const byHost = {};
		for (const h of [net.config.host, ...(net.config.servers || []).map((x) => x?.host)]) if (h && (w[h] || w["*"])) byHost[h] = w[h] || w["*"];
		const pass = byHost[net.config.host] || Object.values(byHost)[0];
		if (!pass) return null;
		if (!net.session.guest && !this.config.webircAccounts) return null;
		const ip = net.session.lastIp;
		if (!ip) return null;
		// WEBIRC's gateway name can show up in WHOIS for opers: the installation's name, not the software's
		return { password: pass, byHost, gateway: this.appName().replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32) || "webirc", hostname: ip, ip };
	}

	sanitizeNetworkConfig(c, partial = false) {
		const out = {};
		const str = (v, max = 256) => (v === undefined ? undefined : String(v).slice(0, max));
		if (this.config.lockNetwork) {
			const d = this.config.defaultNetwork;
			Object.assign(out, { host: d.host, port: d.port, tls: d.tls, tlsServername: d.tlsServername });
			if (c.name !== undefined || !partial) out.name = str(c.name || d.name);
		} else {
			if (c.host !== undefined || !partial) out.host = str(c.host || this.config.defaultNetwork.host);
			if (c.port !== undefined || !partial) out.port = Math.max(1, Math.min(65535, parseInt(c.port, 10) || 6697));
			if (c.tls !== undefined || !partial) out.tls = c.tls !== false;
			if (c.rejectUnauthorized !== undefined) out.rejectUnauthorized = !!c.rejectUnauthorized;
			if (Array.isArray(c.servers)) out.servers = parseServerList(c.servers, out.tls ?? c.tls);
			if (c.name !== undefined || !partial) out.name = str(c.name || c.host || "IRC");
		}
		if (c.password !== undefined) out.password = str(c.password);
		for (const k of ["nick", "username", "realname"]) if (c[k] !== undefined) out[k] = str(c[k], k === "realname" ? 200 : 64);
		if (!partial && !out.nick) out.nick = "guest" + Math.floor(Math.random() * 1000);
		if (c.sasl) out.sasl = { mechanism: str(c.sasl.mechanism || "AUTO", 32), account: str(c.sasl.account || ""), password: c.sasl.password === undefined ? undefined : str(c.sasl.password) };
		if (Array.isArray(c.autojoin)) out.autojoin = c.autojoin.map((x) => str(x, 100)).filter(Boolean).slice(0, 200);
		if (Array.isArray(c.commands)) out.commands = c.commands.map((x) => str(x, 400)).filter(Boolean).slice(0, 50);
		if (Array.isArray(c.ignores)) out.ignores = c.ignores.map((x) => str(x, 200)).filter(Boolean);
		if (c.autoconnect !== undefined) out.autoconnect = !!c.autoconnect;
		if (c.keepNick !== undefined) out.keepNick = !!c.keepNick;
		if (c.rejoinOnKick !== undefined) out.rejoinOnKick = !!c.rejoinOnKick;
		if (c.orivelSignals !== undefined) out.orivelSignals = !!c.orivelSignals;
		if (c.ipLookupUrl !== undefined) {
			const u = String(c.ipLookupUrl).trim().slice(0, 300);
			out.ipLookupUrl = u === "" || /^https?:\/\/[^\s]+$/i.test(u) ? u : undefined;
		}
		if (c.metadata && !partial) out.metadata = Object.fromEntries(Object.entries(c.metadata).filter(([k]) => /^[a-z0-9_./-]+$/.test(k)).map(([k, v]) => [k, str(v, 1024)]));
		if (c.clientCert && c.clientCert.cert && c.clientCert.key) out.clientCert = { cert: String(c.clientCert.cert), key: String(c.clientCert.key) };
		if (c.clientCert === null) out.clientCert = null;
		if (c.logFolder !== undefined && String(c.logFolder).trim()) out.logFolder = folderBase(c.logFolder);
		return out;
	}

	// ---------- users ----------

	userFile(name) {
		if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) return null;
		return path.join(this.usersDir, name + ".json");
	}

	loadUsers() {
		for (const f of fs.readdirSync(this.usersDir)) {
			if (!f.endsWith(".json")) continue;
			const name = f.slice(0, -5);
			try {
				const s = new UserSession(this, name, path.join(this.usersDir, f));
				this.sessions.set(name, s);
				s.start();
			} catch (e) {
				console.error(`Failed to load user ${name}:`, e.message);
			}
		}
	}

	/** Did this request come in on the guest (public web chat) listener? */
	isGuestReq(req) {
		// "accounts": false — a public-only server: every port is the guest chat.
		if (this.config.accounts === false) return guestConfig(this.config).enabled;
		return !!this.guestHttp && req.socket?.server === this.guestHttp;
	}

	sessionFromRequest(req) {
		const cookies = Object.fromEntries(
			(req.headers.cookie || "").split(";").map((c) => {
				const i = c.indexOf("=");
				let v = c.slice(i + 1).trim();
				try {
					v = decodeURIComponent(v);
				} catch {} // a malformed cookie is just not ours — never an exception
				return [c.slice(0, i).trim(), v];
			}),
		);
		// Browsers send cookies regardless of port: the guest port only ever accepts guest
		// sessions, and the account port never does.
		if (this.isGuestReq(req)) {
			const gt = cookies.orivel_guest || cookies.lumen_guest; // lumen_: set before the rename
			const g = gt ? this.guests?.get(hashToken(gt)) : null;
			return g ? { session: g, tokenHash: null, guest: true } : null;
		}
		const token = cookies.orivel_token || cookies.lumen_token || req.headers["x-orivel-token"] || req.headers["x-lumen-token"]; // lumen_: before the rename
		if (!token) return null;
		const th = hashToken(token);
		for (const s of this.sessions.values()) {
			if (!(s.data.tokens || []).some((t) => t.hash === th)) continue;
			if (!s.idleTokens(this.signInIdleMs()).includes(th)) return { session: s, tokenHash: th, token };
			try {
				s.signOutTokens([th], "signed out: not used for a long time");
			} catch {} // this runs in the WebSocket upgrade too, which must never throw
			return null;
		}
		return null;
	}

	/** How long a sign-in may go unused before it ends (signIn.maxIdleDays, default 90; 0 = never). */
	signInIdleMs() {
		const d = this.config.signIn?.maxIdleDays;
		const days = d === undefined || d === null ? 90 : Number(d);
		return Number.isFinite(days) && days > 0 ? days * 86400_000 : 0;
	}

	pruneIdleSignIns() {
		const idle = this.signInIdleMs();
		for (const s of this.sessions.values()) {
			try {
				s.signOutTokens(s.idleTokens(idle), "signed out: not used for a long time");
			} catch (e) {
				console.error(`[sign-in] ${s.username}: ${e.message}`);
			}
		}
	}

	clientIp(req) {
		// The proxy appends the address it saw: the last entry. Earlier ones come from the client and
		// can be anything (a guest could otherwise hand the IRC server any IP through WEBIRC).
		const peer = req.socket.remoteAddress?.replace(/^::ffff:/, "") || "0.0.0.0";
		// Only a proxy we trust may say who the client is: anyone else reaching this port could write any header
		if (this.config.trustProxy && req.headers["x-forwarded-for"] && this.proxyTrusted(peer)) return String(req.headers["x-forwarded-for"]).split(",").pop().trim();
		return peer;
	}

	/** Is `addr` one of the proxies allowed to set X-Forwarded-For? config trustedProxies (addresses or CIDRs); default this machine only. */
	proxyTrusted(addr) {
		const list = Array.isArray(this.config.trustedProxies) ? this.config.trustedProxies.map(String) : ["127.0.0.1", "::1"];
		const key = list.join(",");
		if (this.proxyListKey !== key) {
			const bl = new BlockList();
			for (const e of list) {
				const [a, bits] = e.trim().split("/");
				const fam = isIP(a) === 6 ? "ipv6" : "ipv4";
				if (!isIP(a)) continue;
				if (bits !== undefined) bl.addSubnet(a, Number(bits), fam);
				else bl.addAddress(a, fam);
			}
			this.proxyList = bl;
			this.proxyListKey = key;
		}
		const fam = isIP(addr);
		return !!fam && this.proxyList.check(addr, fam === 6 ? "ipv6" : "ipv4");
	}

	sameOrigin(req) {
		const origin = req.headers.origin;
		if (!origin) return true;
		try {
			return new URL(origin).host === req.headers.host;
		} catch {
			return false;
		}
	}

	// ---------- HTTP ----------

	async handleHttp(req, res) {
		const url = new URL(req.url, "http://x");
		const p = url.pathname;
		setFetchName(this.appName()); // current after config reloads and hot updates
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Referrer-Policy", "no-referrer");
		if (req.socket.encrypted && this.config.https?.hsts !== false && this.tls.info && !this.tls.info.expired) {
			res.setHeader("Strict-Transport-Security", "max-age=15552000");
		}
		try {
			if (p === "/api/health") return json(res, 200, { ok: true });
			if (this.isGuestReq(req)) {
				if (p === "/api/login" || p.startsWith("/api/passkey/")) return json(res, 403, { error: "This is the guest chat" });
				if (p === "/api/guest" && req.method === "POST") return await this.apiGuest(req, res);
				if (p === "/api/guest/challenge") return this.apiGuestChallenge(req, res);
				if (p === "/api/logout" && req.method === "POST") return this.apiGuestLeave(req, res);
				if (p === "/api/me") {
					const auth = this.sessionFromRequest(req);
					const g = guestConfig(this.config);
					return json(res, auth ? 200 : 401, { guest: true, user: auth ? auth.session.networks.get("net")?.nick || "guest" : undefined, network: this.config.defaultNetwork?.name, title: this.config.title || null, name: this.appName(), channels: g.channels, defaultNick: makeGuestNick(g.defaultNick) });
				}
				if (p === "/api/upload" && !guestConfig(this.config).uploads) return json(res, 403, { error: "Uploads aren't available in guest chat" });
				if (p === "/api/avatar" && req.method === "POST") return await this.apiAvatar(req, res, url);
				// Link previews and the media proxy fetch any URL from Orivel's address, so strangers don't get
				// them unless the admin says so. Avatars (/img) stay: images only, 8 MB, cached, and rate-limited.
				if ((p === "/api/preview" || p === "/media" || p === "/thumb") && !guestConfig(this.config).linkPreviews) return notFound(res);
				if (p === "/img") {
					const auth = this.sessionFromRequest(req);
					if (!auth || !rateOk((auth.session.guestRates ||= new Map()), "img", 120, 60_000)) return notFound(res);
				}
			}
			if (p === "/api/login" && req.method === "POST") return await this.apiLogin(req, res);
			if ((p === "/api/passkey/options" || p === "/api/passkey/login") && req.method === "POST") return await this.apiPasskey(req, res, p);
			if (p === "/api/logout" && req.method === "POST") return this.apiLogout(req, res);
			if (p === "/api/me") {
				const auth = this.sessionFromRequest(req);
				return json(res, auth ? 200 : 401, auth ? { user: auth.session.username, title: this.config.title || null, name: this.appName() } : { error: "unauthorized", title: this.config.title || null, name: this.appName() });
			}
			if (p === "/api/upload" && req.method === "POST") return await this.apiUpload(req, res);
			if (p === "/api/export-data" && req.method === "GET") return await this.apiExportData(req, res);
			if (p === "/api/transcribe" && req.method === "POST") return await this.apiTranscribe(req, res);
			if (p === "/api/avatar" && req.method === "POST") return await this.apiAvatar(req, res, url);
			if (p === "/api/preview") return await this.apiPreview(req, res, url);
			if (p === "/img") return await this.imageProxy(req, res, url);
			if (p === "/media") return await this.mediaProxy(req, res, url);
			if (p === "/thumb") return await this.thumbnail(req, res, url);
			if (p.startsWith("/uploads/")) return this.serveUpload(req, res, p);
			return this.serveStatic(req, res, p);
		} catch (e) {
			console.error(e);
			if (!res.headersSent) json(res, 500, { error: "internal error" });
			else res.end();
		}
	}

	async apiLogin(req, res) {
		const ip = this.clientIp(req);
		if (!this.sameOrigin(req)) return json(res, 403, { error: "bad origin" });
		if (!this.loginLimiter.hit(limiterKey(ip))) return json(res, 429, { error: "Too many attempts, try again later" });
		const body = JSON.parse((await readBody(req, 10_000)).toString() || "{}");
		const name = String(body.username || "");
		// Wrong guesses are also counted per account name (whether or not it exists), so spreading them over
		// many addresses doesn't help. A signed-in browser's cookie is unaffected.
		const nameKey = name.toLowerCase().slice(0, 64);
		if (this.accountLimiter.blocked(nameKey)) return json(res, 429, { error: "Too many attempts, try again later" });
		const file = this.userFile(name);
		const s = file && this.sessions.get(name);
		// An unknown name is checked against a dummy hash, so it takes as long as a wrong password (no username discovery by timing)
		const ok = verifyPassword(body.password || "", s ? s.data.password : dummyHash());
		if (!s || !ok) {
			this.accountLimiter.hit(nameKey);
			return json(res, 401, { error: "Invalid username or password" });
		}
		const second = secondFactor(this, s, body.code);
		if (second) return json(res, second.status, second.body);
		await this.signIn(req, res, s, { password: String(body.password || "") });
	}

	async apiPasskey(req, res, p) {
		if (!this.sameOrigin(req)) return json(res, 403, { error: "bad origin" });
		if (!this.loginLimiter.hit(limiterKey(this.clientIp(req)))) return json(res, 429, { error: "Too many attempts, try again later" });
		let rpId = "";
		try {
			rpId = new URL(req.headers.origin).hostname;
		} catch {
			return json(res, 403, { error: "bad origin" });
		}
		if (p === "/api/passkey/options") return json(res, 200, { challenge: passkeyChallenge(this), rpId });
		let session;
		try {
			session = passkeyLogin(this, JSON.parse((await readBody(req, 20_000)).toString() || "{}"), { origin: req.headers.origin, rpId });
		} catch (e) {
			return json(res, 401, { error: e.message });
		}
		await this.signIn(req, res, session);
	}

	/** Start a browser sign-in for a user who has just proved who they are. */
	async signIn(req, res, s, { password = null } = {}) {
		const ip = this.clientIp(req);
		const token = newToken();
		// Room for this one: the oldest sign-in ends properly (its windows close, its pushes stop)
		s.signOutTokens(s.idleTokens(this.signInIdleMs()), "signed out: not used for a long time");
		const old = s.data.tokens || [];
		if (old.length > 19) s.signOutTokens(old.slice(0, old.length - 19).map((t) => t.hash), "signed out: signed in on too many devices");
		s.data.tokens = [
			...(s.data.tokens || []),
			{ hash: hashToken(token), created: Date.now(), agent: String(req.headers["user-agent"] || "").slice(0, 200), ip },
		];
		s.pruneDeviceWraps?.();
		s.prunePush?.();
		s.save();
		// Encrypted history: the password creates or unlocks this account's key, and this browser gets a copy
		if (password && this.historyCrypto) {
			try {
				await s.historyWithPassword(password, { kek: deviceKey(token, s.username), tokenHash: hashToken(token) });
			} catch (e) {
				console.error(`[history] ${s.username}: ${e.message}`);
			}
		}
		const secure = req.socket.encrypted || req.headers["x-forwarded-proto"] === "https";
		res.setHeader(
			"Set-Cookie",
			`orivel_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}${secure ? "; Secure" : ""}`,
		);
		json(res, 200, { ok: true, user: s.username });
	}

	/** Guest chat: pick a nick (and optionally a NickServ password) and go. */
	async apiGuest(req, res) {
		const g = guestConfig(this.config);
		const ip = this.clientIp(req);
		if (!this.sameOrigin(req)) return json(res, 403, { error: "bad origin" });
		if (!this.config.defaultNetwork?.host) return json(res, 503, { error: "Guest chat isn't configured (no defaultNetwork)" });
		const body = JSON.parse((await readBody(req, 10_000)).toString() || "{}");
		const nick = String(body.nick || "").trim() || makeGuestNick(g.defaultNick);
		if (!new RegExp(g.nickPattern).test(nick)) return json(res, 400, { error: "That nickname isn't allowed — letters, digits and [ ] \\ ` _ ^ { | } -, not starting with a digit" });
		this.guests ||= new Map();
		const live = [...this.guests.values()];
		if (live.length >= g.maxTotal) return json(res, 503, { error: "The web chat is full right now — try again in a little while" });
		const bucket = ipBucket(ip); // IPv6: per /64, or the limit means nothing
		if (live.filter((x) => x.ipBucket === bucket).length >= g.maxPerIp) return json(res, 429, { error: `Only ${g.maxPerIp} web chat sessions per connection` });
		this.guestRate ||= new Map();
		const now = Date.now();
		const recent = (this.guestRate.get(bucket) || []).filter((t) => now - t < 3600_000);
		if (recent.length >= g.perIpPerHour) return json(res, 429, { error: "Too many new sessions from your connection — try again later" });
		// IPv6: one person can hold a whole /48 (65,536 /64s), enough to fill the chat on their own.
		const site = ipSite(ip);
		const siteKey = site && "site " + site;
		const siteRecent = site ? (this.guestRate.get(siteKey) || []).filter((t) => now - t < 3600_000) : [];
		if (site && live.filter((x) => x.ipSite === site).length >= g.maxPerSite) return json(res, 429, { error: "Too many web chat sessions from your network" });
		if (site && siteRecent.length >= g.perSitePerHour) return json(res, 429, { error: "Too many new sessions from your network — try again later" });
		if (!this.checkProofOfWork(body.pow, ip)) return json(res, 400, { error: "The browser check failed — reload the page and try again", pow: true });
		recent.push(now);
		this.guestRate.set(bucket, recent);
		if (site) this.guestRate.set(siteKey, [...siteRecent, now]);
		if (this.guestRate.size > 50_000) for (const [k, v] of this.guestRate) if (!v.some((t) => now - t < 3600_000)) this.guestRate.delete(k);
		let channels = Array.isArray(body.channels) ? body.channels.map(String).filter((c) => /^[#&][^\s,\x07]{1,49}$/.test(c)).slice(0, 10) : null;
		if (!channels?.length) channels = g.channels;
		const password = body.password ? String(body.password).slice(0, 200) : null;
		const s = new GuestSession(this, { nick, password, ip, channels });
		const token = newToken();
		this.guests.set(hashToken(token), s);
		s.start();
		s.endTimer = setTimeout(() => this.endGuest(s), g.graceSeconds * 1000); // if no tab ever connects
		s.endTimer.unref?.();
		const secure = req.socket.encrypted || req.headers["x-forwarded-proto"] === "https";
		// A session cookie: gone when the browser closes.
		res.setHeader("Set-Cookie", `orivel_guest=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
		console.log(`[guest] ${nick} from ${ip} joined (${this.guests.size} guest(s) online)`);
		json(res, 200, { ok: true, user: nick });
	}

	/** Proof-of-work "slow down" check for guest joins: cheap for one person, costly for a botnet. */
	powBits() {
		const g = guestConfig(this.config);
		return g.powBits ?? (this.tls.enabled ? 16 : 0);
	}
	/** Harder as the chat fills up: +2 bits (4× the work) at half full, +4 (16×) at 80%. */
	powBitsNow() {
		const base = this.powBits();
		if (!base) return 0;
		const g = guestConfig(this.config);
		const full = (this.guests?.size || 0) / Math.max(1, g.maxTotal);
		return base + (full >= 0.8 ? 4 : full >= 0.5 ? 2 : 0);
	}
	powSign(text) {
		this.powSecret ||= crypto.randomBytes(32);
		return crypto.createHmac("sha256", this.powSecret).update(text).digest("base64url").slice(0, 22);
	}
	/**
	 * Challenges are signed rather than stored ("bits.expiry.random.signature", bound to the asker's
	 * address), so asking for them costs the server nothing to remember. Only solved ones are kept,
	 * until they expire, to stop them being used twice.
	 */
	apiGuestChallenge(req, res) {
		const bits = this.powBitsNow();
		if (!bits) return json(res, 200, { bits: 0 });
		const body = `${bits}.${Date.now() + 5 * 60_000}.${crypto.randomBytes(9).toString("base64url")}`;
		json(res, 200, { challenge: `${body}.${this.powSign(body + "|" + ipBucket(this.clientIp(req)))}`, bits });
	}
	checkProofOfWork(pow, ip) {
		const min = this.powBits();
		if (!min) return true;
		const challenge = String(pow?.challenge || "").slice(0, 100);
		const [b, exp, rnd, sig] = challenge.split(".");
		const bits = parseInt(b, 10);
		const now = Date.now();
		if (!rnd || !sig || !(bits >= min && bits <= 32) || !(Number(exp) > now)) return false;
		const want = Buffer.from(this.powSign(`${b}.${exp}.${rnd}|${ipBucket(ip)}`));
		const got = Buffer.from(sig);
		if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return false;
		this.powUsed ||= new Map();
		if (now - (this.powSwept || 0) > 10_000) {
			this.powSwept = now;
			for (const [k, e] of this.powUsed) if (e < now) this.powUsed.delete(k);
		}
		if (this.powUsed.has(challenge) || this.powUsed.size >= 100_000) return false;
		const h = crypto.createHash("sha256").update(`${challenge}:${String(pow.nonce ?? "").slice(0, 20)}`).digest();
		for (let i = 0; i < bits; i++) if (h[i >> 3] & (0x80 >> (i & 7))) return false;
		this.powUsed.set(challenge, Number(exp)); // single use
		return true;
	}

	apiGuestLeave(req, res) {
		const auth = this.sessionFromRequest(req);
		if (auth?.guest) this.endGuest(auth.session);
		res.setHeader("Set-Cookie", ["orivel_guest=; Path=/; HttpOnly; Max-Age=0", "lumen_guest=; Path=/; HttpOnly; Max-Age=0"]);
		json(res, 200, { ok: true });
	}

	/** A guest left (or never came back): quit IRC and forget everything about them. */
	endGuest(s, notice = null) {
		if (!this.guests) return;
		// Its windows stay open until the close handshake ends (a client can drag that out, and ws still
		// delivers their messages meanwhile): nothing they send may act for a guest who is gone
		s.ended = true;
		let found = false;
		for (const [k, v] of this.guests) if (v === s) found = this.guests.delete(k);
		if (found) {
			const net = [...s.networks.values()][0];
			const mins = Math.round((Date.now() - (s.createdAt || Date.now())) / 60000);
			console.log(`[guest] ${net?.nick || "?"} from ${s.lastIp || "?"} left after ${mins} min${notice ? ` (${notice})` : ""} (${this.guests.size} guest(s) online)`);
		}
		clearTimeout(s.endTimer);
		clearTimeout(s.ageTimer);
		if (notice) for (const ws of s.sockets) s.send(ws, { t: "notice", text: notice });
		for (const n of s.networks.values()) n.disconnect();
		for (const ws of s.sockets) ws.close(4001, "left");
		try {
			s.store.deleteUser(s.username);
		} catch {}
	}

	/** The guest listener (config "guest": { "enabled": true, "port": 5001 }). Safe to call again. */
	/**
	 * Match the separate guest listener to config.json: open, close or move it. Switching to
	 * public-only ("accounts": false) closes it too, since the main port is the guest chat then.
	 * Guests already chatting stay connected when it moves (their sessions don't belong to a listener),
	 * but turning guest chat off ends them.
	 */
	async syncGuestListener() {
		const g = guestConfig(this.config);
		if (this.guestHttp && (this.config.accounts === false || !g.enabled || this.guestHttp.address()?.port !== g.port)) {
			this.guestHttp.close();
			this.guestHttp = null;
		}
		// Not in public-only mode: there every user is a guest on the main port, whatever guest.enabled says
		if (this.config.accounts !== false && !g.enabled) for (const s of [...(this.guests?.values() || [])]) this.endGuest(s, "Guest chat has been turned off");
		return this.startGuestListener();
	}

	async startGuestListener() {
		const g = guestConfig(this.config);
		if (this.config.accounts === false) return null; // public-only: the main port is the guest chat
		if (!g.enabled) {
			if (this.guestHttp) {
				this.guestHttp.close();
				this.guestHttp = null;
				for (const s of [...(this.guests?.values() || [])]) this.endGuest(s);
			}
			return null;
		}
		if (this.guestHttp?.listening) return this.guestHttp.address();
		const handler = (req, res) => this.handleHttp(req, res);
		const srv = this.tls.enabled ? https.createServer(this.tls.serverOptions(), handler) : http.createServer(handler);
		srv.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
		await new Promise((resolve, reject) => {
			srv.once("error", reject);
			srv.listen(g.port, g.host || this.config.host, resolve);
		}).catch((e) => {
			console.error(`[guest] can't listen on port ${g.port}: ${e.code === "EADDRINUSE" ? "already in use" : e.message}`);
			throw e;
		});
		this.guestHttp = srv;
		if (this.tls.enabled) this.tls.attachExtra(srv);
		console.log(`[guest] web chat for guests on ${this.tls.enabled ? "https" : "http"} port ${g.port}`);
		return srv.address();
	}

	apiLogout(req, res) {
		const auth = this.sessionFromRequest(req);
		if (auth) {
			auth.session.signOutTokens([auth.tokenHash], "signed out");
		}
		res.setHeader("Set-Cookie", ["orivel_token=; Path=/; HttpOnly; Max-Age=0", "lumen_token=; Path=/; HttpOnly; Max-Age=0"]);
		json(res, 200, { ok: true });
	}

	/** POST a recording, get {text}: the audio is not kept. Accounts only (it costs CPU); one at a time per user. */
	async apiTranscribe(req, res) {
		const auth = this.sessionFromRequest(req);
		if (!auth || !this.sameOrigin(req)) return json(res, 401, { error: "unauthorized" });
		if (auth.session.guest || !sttReady(this.config)) return json(res, 403, { error: "Speech to text isn't available here" });
		const body = await readBody(req, (this.config.uploads?.maxSizeMB || 25) * 1024 * 1024);
		this.transcriber ||= new Transcriber(() => this.config);
		try {
			json(res, 200, { text: await this.transcriber.transcribe(body, auth.session.username) });
		} catch (e) {
			json(res, e.status || 500, { error: e.message });
		}
	}

	/** GET /api/export-data: the signed-in account's chats and files as one zip (see userzip.js). */
	async apiExportData(req, res) {
		const auth = this.sessionFromRequest(req);
		if (!auth || auth.guest || req.headers["sec-fetch-site"] === "cross-site") return json(res, 401, { error: "unauthorized" });
		const user = auth.session.username;
		this.exporting ||= new Set();
		if (this.exporting.has(user)) return json(res, 429, { error: "An export is already running for this account" });
		this.exporting.add(user);
		let closed = false;
		res.on("close", () => (closed = true));
		try {
			const { exportUserZip } = await import("./userzip.js");
			const day = new Date().toISOString().slice(0, 10);
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Disposition": `attachment; filename="${this.appName().replace(/[^\w.-]+/g, "-")}-data-${user.replace(/[^\w.-]+/g, "_")}-${day}.zip"`,
				"Cache-Control": "no-store",
			});
			const write = (b) => {
				if (closed) throw new Error("download cancelled");
				return res.write(b) ? undefined : new Promise((r) => res.once("drain", r));
			};
			const r = await exportUserZip({ session: auth.session, store: this.store, uploadsDir: this.uploadsDir, appName: this.appName(), write });
			res.end();
			console.log(`[export] ${user}: ${r.messages} messages in ${r.chats} conversations, ${r.files} files`);
		} catch (e) {
			console.error(`[export] ${user}: ${e.message}`);
			res.destroy(); // the zip is incomplete: end the connection so the browser shows a failed download
		} finally {
			this.exporting.delete(user);
		}
	}

	async apiUpload(req, res) {
		const auth = this.sessionFromRequest(req);
		if (!auth || !this.sameOrigin(req)) return json(res, 401, { error: "unauthorized" });
		if (!this.config.uploads?.enabled) return json(res, 403, { error: "uploads disabled" });
		const max = (this.config.uploads.maxSizeMB || 25) * 1024 * 1024;
		const name = decodeURIComponent(String(req.headers["x-filename"] || "file")).replace(/[^\w.\-() ]+/g, "_").slice(-120) || "file";
		// Say so plainly: a dropped connection looks like "Failed to fetch" in the browser
		const tooBig = () => json(res, 413, { error: `That file is larger than the ${this.config.uploads.maxSizeMB || 25} MB limit here` });
		if (Number(req.headers["content-length"]) > max) return tooBig();
		let body;
		try {
			body = await readBody(req, max);
		} catch (e) {
			if (e.message === "Body too large") return tooBig();
			throw e;
		}
		const id = crypto.randomBytes(12).toString("base64url");
		const dir = path.join(this.uploadsDir, id);
		fs.mkdirSync(dir);
		fs.writeFileSync(path.join(dir, name), body);
		if (!auth.guest) auth.session.uploadAdded({ id, name, size: body.length, time: Date.now() });
		const rel = `/uploads/${id}/${encodeURIComponent(name)}`;
		const base = this.publicBase() || `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`;
		json(res, 200, { url: base + rel, path: rel, size: body.length });
	}

	/**
	 * Where an avatar lives: one stable, unguessable folder per identity, so a new upload replaces
	 * the old one. Guests are identified by their IRC account (so the avatar is theirs again next
	 * time they log in), account users by Orivel user and network.
	 */
	avatarDir(net) {
		const s = net.session;
		let identity;
		if (s.guest) {
			const account = net.conn?.account;
			if (!account || account === "*") return null;
			identity = `account\0${(net.ircNetworkName() || net.config.host || "").toLowerCase()}\0${account.toLowerCase()}`;
		} else identity = `user\0${s.username}\0${net.id}`;
		const keyFile = path.join(this.home, "avatar.key");
		if (!this.avatarKey) {
			try {
				this.avatarKey = fs.readFileSync(keyFile);
			} catch {
				this.avatarKey = crypto.randomBytes(32);
				fs.writeFileSync(keyFile, this.avatarKey, { mode: 0o600 });
			}
		}
		return avatarId(this.avatarKey, identity);
	}

	/** Where a guest's notify list is kept: per registered account, never under the public uploads folder. */
	guestNotifyFile(net) {
		const id = net.session.guest && net.guestAccount?.() ? this.avatarDir(net) : null;
		return id ? path.join(this.home, "guest-notify", id.slice(3) + ".json") : null;
	}

	loadGuestNotify(net) {
		const file = this.guestNotifyFile(net);
		try {
			const list = file ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
			return Array.isArray(list) ? list.map(String).filter((n) => n && n.length <= 64).slice(0, 100) : [];
		} catch {
			return [];
		}
	}

	saveGuestNotify(net, list) {
		const file = this.guestNotifyFile(net);
		if (!file) return;
		try {
			fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
			if (list.length) fs.writeFileSync(file, JSON.stringify(list.slice(0, 100)), { mode: 0o600 });
			else fs.rmSync(file, { force: true });
		} catch (e) {
			console.error("[guest] couldn't save a notify list:", e.message);
		}
	}

	/** Delete one file upload. Only ever an upload folder, never an avatar or anything else. */
	deleteUpload(id) {
		if (!UPLOAD_ID.test(String(id))) return false;
		const dir = path.join(this.uploadsDir, id);
		if (!fs.existsSync(dir)) return false;
		fs.rmSync(dir, { recursive: true, force: true });
		return true;
	}

	/** uploads.maxAgeDays: file uploads older than that go (avatars stay). */
	pruneUploads() {
		const days = Number(this.config.uploads?.maxAgeDays);
		if (!Number.isFinite(days) || days <= 0) return 0;
		const cutoff = Date.now() - days * 86400_000;
		let n = 0;
		try {
			for (const id of fs.readdirSync(this.uploadsDir)) {
				if (!UPLOAD_ID.test(id)) continue;
				const dir = path.join(this.uploadsDir, id);
				if (fs.statSync(dir).mtimeMs < cutoff && this.deleteUpload(id)) n++;
			}
		} catch (e) {
			console.error(`[uploads] expiring old uploads: ${e.message}`);
		}
		if (n) console.log(`[uploads] removed ${n} upload${n === 1 ? "" : "s"} older than ${days} days`);
		return n;
	}

	/** The avatar stored for this connection's identity, as a URL, or null. */
	storedAvatar(net) {
		const id = this.avatarDir(net);
		if (!id) return null;
		const dir = path.join(this.uploadsDir, id);
		const file = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.startsWith("avatar."));
		if (!file) return null;
		const v = Math.floor(fs.statSync(path.join(dir, file)).mtimeMs);
		return `${this.publicBase()}/uploads/${id}/${file}?v=${v}`;
	}

	/**
	 * POST /api/avatar?net=<id>: an avatar image only (the page crops and resizes it first). Works
	 * for guests when general uploads are off, but only once they're logged in to a registered nick.
	 */
	async apiAvatar(req, res, url) {
		const auth = this.sessionFromRequest(req);
		if (!auth || !this.sameOrigin(req)) return json(res, 401, { error: "unauthorized" });
		const s = auth.session;
		if (s.guest ? guestConfig(this.config).avatars === false : !this.config.uploads?.enabled) return json(res, 403, { error: "Avatar uploads aren't available here" });
		const net = s.networks.get(String(url.searchParams.get("net") || "")) || [...s.networks.values()][0];
		if (!net) return json(res, 400, { error: "No such network" });
		if (s.guest && (!net.conn?.account || net.conn.account === "*")) {
			return json(res, 403, { error: "Log in to your registered nickname first (its password when joining, or /msg NickServ IDENTIFY <password>). The avatar is then kept for that account." });
		}
		if (s.guest && !s.guestAllow("avatar", 5, 3600_000)) return json(res, 429, { error: "Too many avatar uploads — try again later" });
		const body = await readBody(req, 2 * 1024 * 1024).catch(() => null);
		if (!body) return json(res, 413, { error: "That image is too large (2 MB at most)" });
		// What the bytes are, not what the browser says they are
		const ext = body.subarray(0, 4).toString("hex") === "89504e47" ? "png" : body.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpg" : body.subarray(0, 4).toString() === "GIF8" ? "gif" : body.subarray(0, 4).toString() === "RIFF" && body.subarray(8, 12).toString() === "WEBP" ? "webp" : null;
		if (!ext) return json(res, 415, { error: "Please choose a PNG, JPEG, GIF or WebP image" });
		const id = this.avatarDir(net);
		const dir = path.join(this.uploadsDir, id);
		fs.mkdirSync(dir, { recursive: true });
		for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true });
		fs.writeFileSync(path.join(dir, `avatar.${ext}`), body);
		const rel = `/uploads/${id}/avatar.${ext}?v=${Date.now()}`;
		const base = this.publicBase() || `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`;
		json(res, 200, { url: base + rel, path: rel, size: body.length });
	}

	serveUpload(req, res, p) {
		const parts = p.split("/").slice(2).map(decodeURIComponent);
		if (parts.length !== 2 || parts.some((x) => !x || x.includes("..") || x.includes("/"))) return notFound(res);
		const file = path.join(this.uploadsDir, parts[0], parts[1]);
		if (!fs.existsSync(file)) return notFound(res);
		const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
		res.setHeader("Content-Type", INLINE_SAFE.test(type) ? type : "application/octet-stream");
		res.setHeader("Content-Disposition", `${INLINE_SAFE.test(type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(parts[1])}`);
		res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
		// Not a year and immutable: a deleted or expired upload should stop being served from caches soon
		res.setHeader("Cache-Control", "public, max-age=86400");
		res.setHeader("Access-Control-Allow-Origin", "*");
		res.setHeader("Accept-Ranges", "bytes");
		const size = fs.statSync(file).size;
		const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
		if (range && (range[1] || range[2])) {
			let start = range[1] ? parseInt(range[1], 10) : size - parseInt(range[2], 10);
			let end = range[1] && range[2] ? parseInt(range[2], 10) : size - 1;
			start = Math.max(0, start);
			end = Math.min(size - 1, end);
			if (start > end || start >= size) {
				res.writeHead(416, { "Content-Range": `bytes */${size}` });
				return res.end();
			}
			res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
			if (req.method === "HEAD") return res.end();
			return fs.createReadStream(file, { start, end }).pipe(res);
		}
		res.setHeader("Content-Length", size);
		if (req.method === "HEAD") return res.end();
		fs.createReadStream(file).pipe(res);
	}

	/** Server-wide hard limit for previewed media, in MB (admins: "prefetch": { "maxSizeMB": 50 }). */
	mediaCapMB() {
		return Math.max(1, Number(this.config.prefetch?.maxSizeMB) || 50);
	}

	/** URL the browser should load media from (proxied unless the admin turned that off). */
	mediaUrl(u) {
		if (!u) return null;
		if (u.startsWith("/uploads/")) return u;
		return this.config.prefetch?.proxyImages ? "/media?url=" + encodeURIComponent(u) : u;
	}

	/** Preview for a file uploaded to this Orivel server: answered from disk, no fetch needed. */
	localUploadPreview(target, req) {
		let u;
		try {
			u = new URL(target);
		} catch {
			return null;
		}
		const base = this.publicBase();
		const ours = u.host === req.headers.host || (base && target.startsWith(base + "/uploads/"));
		if (!ours || !u.pathname.startsWith("/uploads/")) return null;
		const parts = u.pathname.split("/").slice(2).map(decodeURIComponent);
		if (parts.length !== 2 || parts.some((x) => !x || x.includes("..") || x.includes("/"))) return null;
		const file = path.join(this.uploadsDir, parts[0], parts[1]);
		if (!fs.existsSync(file)) return { url: target, type: "none" };
		const size = fs.statSync(file).size;
		const mime = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
		const local = `/uploads/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`;
		const kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";
		const out = { url: target, type: kind, media: kind === "file" ? undefined : local, mime, size, name: parts[1], local: true };
		if (kind === "image") {
			const fd = fs.openSync(file, "r");
			const head = Buffer.alloc(Math.min(size, 256_000));
			fs.readSync(fd, head, 0, head.length, 0);
			fs.closeSync(fd);
			Object.assign(out, imageSize(head) || {});
		}
		return out;
	}

	/** /thumb?src=<image url or /uploads/…>&w=<px>: a small WebP (config "thumbnails": true). */
	async thumbnail(req, res, url) {
		// Link-card pictures (card=1, small) are always made; everything else needs "thumbnails": true.
		const card = url.searchParams.get("card") === "1";
		if (!this.sessionFromRequest(req) || !(this.config.thumbnails || card)) return notFound(res);
		const src = url.searchParams.get("src") || "";
		const { makeThumb, ThumbCache, bucketWidth } = await import("./thumbs.js");
		const w = card ? CARD_THUMB : bucketWidth(Math.max(1, parseInt(url.searchParams.get("w"), 10) || 480));
		this.thumbs ||= new ThumbCache(path.join(this.home, "cache", "thumbs"), (this.config.thumbnailCacheMB || 300) * 1048576);
		const cap = Math.min(this.mediaCapMB(), 30) * 1048576;
		let body;
		try {
			body = await this.thumbs.get(`${w}|${src}`, async () => {
				let input;
				if (src.startsWith("/uploads/")) {
					const parts = src.split("/").slice(2).map(decodeURIComponent);
					if (parts.length !== 2 || parts.some((x) => !x || x.includes("..") || x.includes("/") || x.includes("\\"))) throw new Error("bad path");
					const file = path.join(this.uploadsDir, parts[0], parts[1]);
					if (fs.statSync(file).size > cap) throw new Error("too big");
					input = fs.readFileSync(file);
				} else if (/^https?:\/\//i.test(src)) {
					const r = await safeFetch(src, { maxBytes: cap, timeout: 20_000, accept: "image/*", allowPrivate: !!this.config.prefetch?.allowPrivateAddresses });
					if (r.status >= 400 || r.truncated || !/^image\//.test(r.headers.get("content-type") || "")) throw new Error("not an image");
					input = r.body;
				} else throw new Error("bad src");
				return makeThumb(input, w);
			});
		} catch {
			return notFound(res); // the browser falls back to the original
		}
		res.writeHead(200, {
			"Content-Type": "image/webp",
			"Content-Length": body.length,
			"Cache-Control": "private, max-age=604800",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		});
		res.end(body);
	}

	/** Stream remote media (image/video/audio) through Orivel with Range support, up to the server cap. */
	async mediaProxy(req, res, url) {
		if (!this.sessionFromRequest(req)) return notFound(res);
		const target = url.searchParams.get("url");
		if (!target || !/^https?:\/\//i.test(target)) return notFound(res);
		const cap = this.mediaCapMB() * 1048576;
		let r;
		try {
			r = await safeFetch(target, {
				stream: true,
				accept: "image/*,video/*,audio/*;q=0.9,*/*;q=0.1",
				headers: req.headers.range ? { range: req.headers.range } : {},
				allowPrivate: !!this.config.prefetch?.allowPrivateAddresses,
			});
		} catch {
			return notFound(res);
		}
		const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
		const total = parseInt((/\/(\d+)$/.exec(r.headers.get("content-range") || "") || [])[1] || r.headers.get("content-length") || "0", 10);
		if (r.status >= 400 || !/^(image|video|audio)\//.test(type)) {
			r.abort();
			return notFound(res);
		}
		if (total > cap) {
			r.abort();
			res.writeHead(413, { "Content-Type": "text/plain" });
			return res.end(`Larger than this server's ${this.mediaCapMB()} MB preview limit`);
		}
		const headers = {
			"Content-Type": type,
			"Cache-Control": "private, max-age=86400",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			"Accept-Ranges": r.headers.get("accept-ranges") || "none",
		};
		for (const h of ["content-length", "content-range", "last-modified", "etag"]) if (r.headers.get(h)) headers[h.replace(/\b\w/g, (c) => c.toUpperCase())] = r.headers.get(h);
		res.writeHead(r.status === 206 ? 206 : 200, headers);
		req.on("close", () => r.abort());
		let sent = 0;
		try {
			for await (const chunk of r.body) {
				sent += chunk.length;
				if (sent > cap) break; // server didn't send a length: enforce the cap while streaming
				// wait for the viewer to take it, or for them to go (a bare "drain" wait never ended then)
				if (!res.write(chunk)) await new Promise((ok) => (res.once("drain", ok), res.once("close", ok)));
				if (res.destroyed) break;
			}
		} catch {
			// remote closed or client went away
		} finally {
			r.abort();
			res.end();
		}
	}

	async apiPreview(req, res, url) {
		if (!this.sessionFromRequest(req)) return json(res, 401, { error: "unauthorized" });
		if (!this.config.prefetch?.enabled) return json(res, 200, { type: "none" });
		const target = url.searchParams.get("url");
		if (!target || !/^https?:\/\//i.test(target)) return json(res, 400, { error: "bad url" });
		const preview = { ...(this.localUploadPreview(target, req) || (await getPreview(target, { allowPrivate: !!this.config.prefetch.allowPrivateAddresses }))) };
		if (preview.media) preview.media = this.mediaUrl(preview.media);
		// Web page cards show their picture at about 84px: a small WebP made (and cached on disk) by
		// Orivel instead of the site's full-size image, which is often 1200px and hundreds of KB.
		// The page falls back to the full image if the thumbnail can't be made (no sharp, odd format).
		if (preview.type === "link" && preview.image && !preview.embed) preview.thumb = `/thumb?card=1&w=${CARD_THUMB}&src=${encodeURIComponent(preview.image)}`;
		if (preview.image && this.config.prefetch.proxyImages) preview.image = this.avatarUrl(preview.image);
		if (preview.video) preview.video = this.mediaUrl(preview.video);
		preview.serverMaxMB = this.mediaCapMB();
		res.setHeader("Cache-Control", "private, max-age=3600");
		json(res, 200, preview);
	}

	async imageProxy(req, res, url) {
		if (!this.sessionFromRequest(req)) return notFound(res);
		const target = url.searchParams.get("url");
		if (!target) return notFound(res);
		let cached = this.imgCache.get(target);
		if (!cached || Date.now() - cached.time > 3600_000) {
			try {
				const r = await safeFetch(target, { maxBytes: 8_000_000, accept: "image/avif,image/webp,image/*;q=0.9", allowPrivate: !!this.config.prefetch?.allowPrivateAddresses });
				const type = (r.headers.get("content-type") || "").split(";")[0].trim();
				if (r.status !== 200 || !/^image\/(png|jpeg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type) || r.truncated) throw new Error("not an image");
				cached = { time: Date.now(), type, body: r.body };
			} catch {
				cached = { time: Date.now(), type: null, body: null };
			}
			if (this.imgCache.size > 500) this.imgCache.delete(this.imgCache.keys().next().value);
			if (!cached.body || cached.body.length < 1_000_000) this.imgCache.set(target, cached);
		}
		if (!cached.body) return notFound(res);
		res.setHeader("Content-Type", cached.type);
		res.setHeader("Cache-Control", "private, max-age=86400");
		// SVGs are served sandboxed so embedded script can't run
		res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
		res.end(cached.body);
	}

	serveStatic(req, res, p) {
		let file = path.normalize(path.join(STATIC_DIR, p));
		if (!file.startsWith(STATIC_DIR)) return notFound(res);
		if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(STATIC_DIR, "index.html");
		if (!fs.existsSync(file)) {
			res.writeHead(500, { "Content-Type": "text/plain" });
			return res.end("Client not built. Run `npm run build` first.");
		}
		const ext = path.extname(file);
		res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
		res.setHeader("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
		if (ext === ".html") {
			res.setHeader(
				"Content-Security-Policy",
				"default-src 'self'; img-src * data: blob:; media-src * blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self' data:; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
			);
		}
		// The page title (before the app starts) carries config "name"; the installed app's name, "appLabel" (else "name")
		const name = this.appName();
		if (name !== "Orivel" && ext === ".html") return res.end(fs.readFileSync(file, "utf8").replace("<title>Orivel</title>", `<title>${name.replace(/&/g, "&amp;")}</title>`));
		const label = this.appLabel();
		if (label !== "Orivel" && ext === ".webmanifest") {
			try {
				return res.end(JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), name: label, short_name: label }));
			} catch {}
		}
		// A precompressed copy (scripts/precompress.js) when the browser takes it
		res.setHeader("Vary", "Accept-Encoding");
		const accept = String(req.headers["accept-encoding"] || "");
		const takes = (enc) => accept.split(",").some((part) => { const [name, ...params] = part.trim().toLowerCase().split(";"); const q = params.map((x) => x.trim()).find((x) => x.startsWith("q=")); return name.trim() === enc && !(q && Number(q.slice(2)) === 0); });
		for (const [enc, suffix] of [["br", ".br"], ["gzip", ".gz"]]) {
			if (!takes(enc) || !fs.existsSync(file + suffix)) continue;
			res.setHeader("Content-Encoding", enc);
			return fs.createReadStream(file + suffix).pipe(res);
		}
		fs.createReadStream(file).pipe(res);
	}

	// ---------- lifecycle ----------

	/** Say so in the journal when the setup is riskier than it should be (nothing is changed). */
	startupWarnings() {
		const c = this.config;
		const warn = (t) => console.warn(`[security] ${t}`);
		const loopback = /^(127\.|::1$|localhost$)/i;
		if (!this.tls.enabled && !c.trustProxy && !loopback.test(String(c.host || ""))) warn(`listening for plain HTTP on ${c.host}:${c.port}, so passwords and sessions cross the network unencrypted: turn on HTTPS (docs/configuration.md), or set "host" to 127.0.0.1 and put a proxy in front`);
		if (c.trustProxy && !Array.isArray(c.trustedProxies)) warn('trustProxy is on: X-Forwarded-For is believed only from 127.0.0.1 and ::1. If your proxy is on another machine, list it in "trustedProxies"');
		if (guestConfig(c).enabled && !Object.keys(c.webirc || {}).length) warn("guest chat is on without WEBIRC: every guest connects from this server's address, so one abusive guest can get the whole server banned. Set up WEBIRC (docs/advanced-configuration.md)");
	}

	async listen() {
		const { host, port } = this.config;
		const handler = (req, res) => this.handleHttp(req, res);
		this.http = this.tls.enabled ? https.createServer(this.tls.serverOptions(), handler) : http.createServer(handler);
		this.wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
		this.http.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
		// Refuse to start twice; then bind HTTP before connecting anyone to IRC.
		if (this.config.control !== false) await startControl(this);
		try {
			await new Promise((resolve, reject) => {
				this.http.once("error", reject);
				this.http.listen(port, host, resolve);
			});
		} catch (e) {
			stopControl(this);
			throw e.code === "EADDRINUSE" ? new Error(`Port ${port} is already in use`) : e;
		}
		if (this.tls.enabled) {
			this.tls.attach(this.http);
			await this.tls.startRedirect();
			if (this.tls.error) console.warn(`[tls] ${this.tls.error}`);
		}
		this.loadUsers();
		await this.startGuestListener().catch(() => {});
		this.startupWarnings();
		this.startSecurityWatch();
		const prune = () => this.config.history?.maxAgeDays && this.store.prune(this.config.history.maxAgeDays).catch((e) => console.error(`[history] expiring old messages: ${e.message}`));
		prune();
		setInterval(prune, 6 * 3600_000).unref();
		this.pruneIdleSignIns();
		setInterval(() => this.pruneIdleSignIns(), 6 * 3600_000).unref();
		// Encrypted history: convert what's stored now, and later anything imported unencrypted meanwhile
		this.historyConvertSoon();
		setInterval(() => this.historyCrypto?.mode && this.historyCrypto.mode !== "off" && this.historyConvertSoon(this.historyConvertedTo || 0), 10 * 60_000).unref();
		this.pruneUploads();
		setInterval(() => this.pruneUploads(), 6 * 3600_000).unref();
		return this.http.address();
	}

	vapidKeys() {
		return (this.vapid ||= loadVapid(this.home));
	}

	checkPushEndpoint(endpoint) {
		return checkEndpoint(endpoint, { allowPrivate: !!this.config.push?.allowPrivate });
	}

	/** Web Push to a user's devices; forgets subscriptions the push service says are gone. */
	async push(session, data, { only, urgency, ttl } = {}) {
		if (this.config.push === false) return [];
		// Also here, for sign-ins removed while the server wasn't running (orivel logout/passwd offline)
		if (session.prunePush?.()) session.save();
		const subs = (session.data.push || []).filter((x) => !only || x.endpoint === only);
		const subject = /^https:/.test(this.config.publicUrl || "") ? this.config.publicUrl : "mailto:orivel@" + (this.config.publicUrl ? new URL(this.config.publicUrl).hostname : "localhost");
		// Pushes that show nothing ("read": take a notification down) only go to Firefox's push service.
		// Chrome (FCM), Safari and Edge subscribe with userVisibleOnly and treat a push that shows no
		// notification as a violation; Chrome Android ended subscriptions over it (HTTP 410). Those
		// devices get `data.visible` instead when there is one (a call that has ended), otherwise nothing.
		const payload = (sub) => pushPayload(data, sub, this.pushSilentOk);
		const results = await Promise.all(
			// A device with its sound off gets its notifications silently (still shown, still badged).
			subs.filter((sub) => payload(sub)).map((sub) => sendPush(sub, payload(sub), { vapid: this.vapidKeys(), subject, ...(urgency ? { urgency } : {}), ...(ttl ? { ttl } : {}), allowPrivate: !!this.config.push?.allowPrivate, ca: this.pushCA }).then((r) => ({ ...r, endpoint: sub.endpoint }))),
		);
		const gone = new Set(results.filter((r) => r.gone).map((r) => r.endpoint));
		if (gone.size) {
			session.data.push = session.data.push.filter((x) => !gone.has(x.endpoint));
			session.save();
			session.pushDevicesChanged?.();
		}
		for (const r of results) {
			const line = `[push] ${session.username}: ${new URL(r.endpoint).host} → ${r.error || "HTTP " + r.status}${r.gone ? " (subscription removed)" : ""}`;
			if (r.error || r.status >= 400) console.warn(line);
			else this.debugLog("push", line);
		}
		return results;
	}

	/**
	 * Routine activity lines (each push delivered, each conversation read) name people and say when
	 * someone was active, so they're only written when asked for: config "debug": { "push": true }.
	 */
	debugLog(kind, line) {
		if (this.config.debug?.[kind]) console.log(line);
	}

	/** Daily check of Node.js and dependencies against known advisories (server/security.js). */
	startSecurityWatch() {
		clearInterval(this.securityTimer);
		clearTimeout(this.securityFirst);
		if (this.config.securityCheck === false) return;
		const check = () => this.runSecurityCheck().catch(() => {});
		this.securityFirst = setTimeout(check, 20_000);
		this.securityFirst.unref?.();
		this.securityTimer = setInterval(check, 24 * 3600_000);
		this.securityTimer.unref?.();
	}

	async runSecurityCheck({ online = this.config.securityCheck !== "offline" } = {}) {
		const { securityReport } = await import("./security.js");
		const r = await securityReport({ online, root: this.codeDir || ROOT });
		this.security = r;
		for (const f of r.findings) if (f.severity === "high" || f.severity === "medium") console.warn(`[security] ${f.severity.toUpperCase()}: ${f.what} → ${f.fix}`);
		return r;
	}

	hotAttach() {
		this.startSecurityWatch();
		this.startGuestListener().catch(() => {});
	}

	/** After a hot update: functions stored on the instance must point at the new code. */
	hotUpgrade() {
		this.historyCrypto ??= null; // encryption is only ever turned on by a (re)start
		this.accountLimiter ??= new RateLimiter(30, 15 * 60_000);
		this.peerDelete = peerDelete;
		this.peerEdit = peerEdit;
		this.peerMetadata = peerMetadata;
		this.peerMetadataChanged = peerMetadataChanged;
	}

	/**
	 * Rebuild or merge text logs while running: live log writing is held (and queued) and the
	 * files closed, the job runs in a worker thread (IRC and browsers carry on), then the queued
	 * lines are written.
	 */
	async runLogJob(kind, opts, users) {
		if (this.logJob) throw new Error("another log rebuild/merge is already running");
		const { Worker } = await import("node:worker_threads");
		this.logJob = true;
		await this.textlog?.pause();
		try {
			return await new Promise((resolve, reject) => {
				const w = new Worker(new URL("./logjob-worker.js", import.meta.url), { workerData: { kind, opts, users }, execArgv: [...process.execArgv, "--disable-warning=ExperimentalWarning"] });
				w.once("message", (m) => (m.ok ? resolve(m) : reject(Object.assign(new Error(m.error), { lines: m.lines }))));
				w.once("error", reject);
				w.once("exit", (code) => code && reject(new Error("log job exited with " + code)));
			});
		} finally {
			const n = this.textlog?.resume() || 0;
			this.logJob = false;
			if (n) console.log(`[textlog] wrote ${n} line(s) that arrived during the log job`);
		}
	}

	onUpgrade(req, socket, head) {
		try {
			this.onUpgradeInner(req, socket, head);
		} catch (e) {
			// An exception here would otherwise take the whole process (and everyone's IRC) down.
			console.error("[ws] upgrade failed:", e.message);
			socket.destroy();
		}
	}

	onUpgradeInner(req, socket, head) {
		if (new URL(req.url, "http://x").pathname !== "/ws" || !this.sameOrigin(req)) return socket.destroy();
		const auth = this.sessionFromRequest(req);
		if (!auth) {
			socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
			return socket.destroy();
		}
		this.wss.handleUpgrade(req, socket, head, (ws) => {
			ws.ua = deviceLabel(req.headers["user-agent"]); // for log lines, e.g. "Chrome on Android"
			ws.tokenHash = auth.tokenHash; // which sign-in this window uses (Settings → Signed-in devices)
			// This browser's copy of the history key opens with a key only its cookie can give (never stored)
			ws.historyKek = auth.token && !auth.guest ? deviceKey(auth.token, auth.session.username) : null;
			ws.origin = req.headers.origin || ""; // passkeys are tied to the address you're using
			const ip = this.clientIp(req);
			if (auth.tokenHash) auth.session.tokenUsed?.(auth.tokenHash, ip, req.headers["user-agent"]);
			this.onSocket(ws, auth.session, ip);
		});
	}

	onSocket(ws, session, ip) {
		let alive = true;
		ws.on("pong", () => (alive = true));
		const iv = setInterval(() => {
			if (!alive) return ws.terminate();
			alive = false;
			ws.ping();
		}, 30_000);
		ws.on("message", (data) => {
			let m;
			try {
				m = JSON.parse(data.toString());
			} catch {
				return;
			}
			if (!session.sockets.has(ws) || session.ended) return; // refused (e.g. too many guest tabs), or the guest has left
			session.onClientMessage(ws, m).catch((e) => console.error("client message error", e));
		});
		ws.on("close", () => {
			clearInterval(iv);
			session.detach(ws);
		});
		session.attach(ws, ip);
	}

	async close() {
		this.closing = true;
		clearTimeout(this.historyTimer);
		stopControl(this);
		for (const g of [...(this.guests?.values() || [])]) this.endGuest(g);
		await new Promise((r) => (this.guestHttp ? this.guestHttp.close(r) : r()));
		await this.tls.close();
		this.textlog?.stop();
		for (const s of this.sessions.values()) s.stop();
		this.wss?.clients.forEach((c) => c.terminate());
		await new Promise((r) => this.http?.close(r));
	}
}

/** Fallback servers: entries like {host, port, tls} or "host", "host:6697", "host:+6697" / "host:6667" (plain). */
export function parseServerList(list, defaultTls = true) {
	const out = [];
	for (const e of list.slice(0, 10)) {
		let host, port, tls;
		if (typeof e === "string") {
			const m = String(e).trim().match(/^\[?([a-z0-9.:-]+?)\]?(?::(\+)?(\d{1,5}))?$/i);
			if (!m) continue;
			host = m[1];
			port = m[3] ? parseInt(m[3], 10) : undefined;
			tls = m[2] ? true : port === 6667 ? false : defaultTls !== false;
		} else if (e && typeof e === "object") {
			host = String(e.host || "").trim();
			port = e.port === undefined ? undefined : parseInt(e.port, 10);
			tls = e.tls === undefined ? defaultTls !== false : !!e.tls;
		}
		if (!host || !/^[a-z0-9.:-]{1,253}$/i.test(host)) continue;
		if (port !== undefined && !(port >= 1 && port <= 65535)) continue;
		out.push({ host, ...(port ? { port } : {}), tls });
	}
	return out;
}

function json(res, status, obj) {
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(obj));
}

function notFound(res) {
	res.writeHead(404, { "Content-Type": "text/plain" });
	res.end("Not found");
}

function readBody(req, max) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (c) => {
			size += c.length;
			if (size > max) {
				reject(new Error("Body too large"));
				req.destroy();
			} else chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

/**
 * "Delete for Orivel users": apply a deletion to every other connection on this Orivel installation that
 * is on the same IRC network. Each copy is checked separately (author or channel operator).
 */
/**
 * Edit for Orivel users: other Orivel sessions on the same IRC network that have this message
 * (same msgid) get the new text — only if it was written by the same person (account, else nick).
 */
/**
 * What another Orivel user on this installation publishes about themselves (avatar, display name…)
 * on the same IRC network, for `nick`. IRC servers often only share metadata between people in a
 * channel together (UnrealIRCd answers anyone else with "permission denied"), so two Orivel users
 * talking only in a DM would never see each other's avatars. They published these values
 * themselves; callers only use them where IRC gave nothing.
 */
export function peerMetadata(fromNet, nick) {
	for (const s of this.sessions.values()) {
		if (s === fromNet.session) continue;
		for (const net of s.networks.values()) {
			if (!net.conn?.registered || !net.isMe(nick) || !net.sameIrcNetwork(fromNet)) continue;
			return net.config.metadata || null;
		}
	}
	return null;
}

/** An Orivel user's own metadata changed: refresh how other Orivel users on that IRC network see them. */
export function peerMetadataChanged(fromNet) {
	for (const s of this.sessions.values()) {
		if (s === fromNet.session) continue;
		for (const net of s.networks.values()) {
			if (!net.sameIrcNetwork(fromNet)) continue;
			// Known from a channel, or someone they have a DM window with (who may not be "known" yet).
			const u = net.getUser(fromNet.nick, !!net.getBuffer(fromNet.nick));
			if (u) net.pushUser(u);
		}
	}
}

export function peerEdit(fromNet, msgid, text) {
	const by = fromNet.selfIdentity();
	const r = { candidates: 0, applied: 0, missing: 0, refused: 0 };
	// Guests share the server's host (without WEBIRC) and use their nick as ident, so a later guest on the same
	// nick looks exactly like an earlier one: never let a guest reach into account users' history
	if (fromNet.session?.guest) return r;
	for (const s of this.sessions.values()) {
		for (const net of s.networks.values()) {
			if (net === fromNet || !net.sameServer(fromNet)) continue;
			r.candidates++;
			const res = net.applyPeerEdit(msgid, by, text);
			if (res === "ok") r.applied++;
			else r[res]++;
		}
	}
	console.log(`[edit] ${fromNet.session.username}/${by.nick} edited ${msgid}: ${r.applied} of ${r.candidates} other Orivel connection(s) updated`);
	return r;
}

export function peerDelete(fromNet, buf, msgid, { dryRun = false } = {}) {
	const by = {
		...fromNet.selfIdentity(),
		channel: buf.type === "channel" ? buf.name : null,
		op: buf.type === "channel" && /[qaoh]/.test(buf.members?.get(fromNet.fold(fromNet.nick)) || ""),
	};
	const r = { candidates: 0, applied: 0, missing: 0, refused: 0, already: 0, otherNetworks: 0 };
	if (fromNet.session?.guest) return r; // see peerEdit
	for (const s of this.sessions.values()) {
		for (const net of s.networks.values()) {
			if (net === fromNet) continue;
			if (!net.sameServer(fromNet)) {
				r.otherNetworks++;
				continue;
			}
			r.candidates++;
			const res = net.applyPeerDelete(msgid, by, { dryRun });
			if (res === "ok") r.applied++;
			else r[res]++;
		}
	}
	if (dryRun) return r;
	const where = fromNet.ircNetworkName() ? `${fromNet.ircNetworkName()} (${fromNet.config.host})` : `${fromNet.config.host} (network name unknown)`;
	console.log(
		`[delete] ${fromNet.session.username}/${by.nick} deleted ${msgid} on ${where}: ${r.applied} of ${r.candidates} other Orivel connection(s) on that network` +
			(r.missing ? `, ${r.missing} had no copy` : "") +
			(r.refused ? `, ${r.refused} refused (not the author or an operator)` : "") +
			(r.already ? `, ${r.already} already deleted` : "") +
			(r.otherNetworks ? `; ${r.otherNetworks} connection(s) on other networks not checked` : ""),
	);
	return r;
}
