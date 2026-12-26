// Stateful IRC network: channels, users, buffers and the IRCv3 feature layer
// (metadata avatars, chathistory, read markers, typing, reactions, replies,
// redaction, multiline, channel rename, monitor, standard replies, ...).
import { IrcConnection, splitText, randomId, SEND_BURST, SEND_GAP_MS } from "./irc/connection.js";
import { compileHider, compileHighlighter, rulesFromWords } from "./highlight.js";
import { handleCommand } from "./commands.js";
import { globToRegExp, sameNetworkHost } from "./util.js";
import { makeCasefold } from "./irc/parser.js";
import nodeNet from "node:net";
import { channelMessage, privateNotice, tellAddons } from "./addons.js";
import { operTimeText } from "./oper-time.js";

const HISTORY_LIMIT = 200;
const IRCCLOUD_IDENT = /^~?[us]id(\d+)$/;

/** Public avatar URL for IRCCloud users (https://blog.irccloud.com/avatars). */
export function irccloudAvatar(ident) {
	const m = ident && IRCCLOUD_IDENT.exec(ident);
	return m ? `https://static.irccloud-cdn.com/avatar-redirect/${m[1]}` : null;
}

/** IRCd aliases for services, as typed (/cs, /chanserv…) → the service that answers. */
const SERVICE_ALIASES = {
	cs: "ChanServ", chanserv: "ChanServ",
	ns: "NickServ", nickserv: "NickServ",
	ms: "MemoServ", memoserv: "MemoServ",
	os: "OperServ", operserv: "OperServ",
	bs: "BotServ", botserv: "BotServ",
	hs: "HostServ", hostserv: "HostServ",
	as: "AuthServ", authserv: "AuthServ",
};

export class Network {
	/**
	 * @param {import('./session.js').UserSession} session
	 * @param {object} config persisted network config
	 */
	constructor(session, config) {
		this.session = session;
		this.config = {
			id: config.id || randomId(),
			name: config.name || config.host,
			host: config.host,
			port: config.port ?? 6697,
			tls: config.tls ?? true,
			servers: Array.isArray(config.servers) ? config.servers : [], // fallbacks: [{host, port, tls}], tried in turn
			rejectUnauthorized: config.rejectUnauthorized ?? true,
			tlsServername: config.tlsServername || undefined, // verify the certificate as this name (admin-set, e.g. defaultNetwork)
			password: config.password || "",
			nick: config.nick || "orivel-user",
			username: config.username || "",
			realname: config.realname || `${session.server?.config?.name ? session.server.appName() : "Orivel IRC"} user`,
			sasl: config.sasl || { mechanism: "AUTO", account: "", password: "" },
			autojoin: [...(config.autojoin || [])],
			bufferOrder: Array.isArray(config.bufferOrder) ? config.bufferOrder.map(String).slice(0, 1000) : [], // sidebar order (buffer keys)
			parted: config.parted || [], // channels shown (with history) but not joined
			logFolder: config.logFolder || null, // text-log folder; fixed once chosen
			queries: config.queries || [],
			notify: Array.isArray(config.notify) ? config.notify.map(String).slice(0, 500) : [], // notify list ("tell me when they're online")
			commands: config.commands || [],
			metadata: config.metadata || {},
			ignores: config.ignores || [],
			buffers: config.buffers || {},
			dmAccepted: Array.isArray(config.dmAccepted) ? config.dmAccepted.slice(-1000) : [],
			cleared: config.cleared || {}, // buffer key -> when "Clear history" was used; kept even after the window is closed
			stsPolicy: config.stsPolicy || null,
			autoconnect: config.autoconnect ?? true,
			keepNick: config.keepNick !== false, // take the nick back if it was in use when connecting
			rejoinOnKick: config.rejoinOnKick === true,
			orivelSignals: config.orivelSignals === true || undefined,
			ipLookupUrl: typeof config.ipLookupUrl === "string" ? config.ipLookupUrl : undefined, // "" = off; unset = ipinfo.io
			ircNetwork: config.ircNetwork || undefined,
			casemapping: config.casemapping || undefined, // the server's CASEMAPPING, remembered for when we're offline
			casemapChecked: config.casemapChecked || undefined, // the server's NETWORK name, remembered for when we're offline
			clientCert: config.clientCert || null,
		};
		this.id = this.config.id;
		this.status = "disconnected";
		this.buffers = new Map(); // key -> buffer
		this.users = new Map(); // casefolded nick -> user
		this.whoisPending = new Map();
		this.silentWhois = new Set();
		this.whoisOpen = new Map(); // /whois <nick> with no window yet: opened on the reply, not if they're offline
		this.presencePending = new Map(); // folded nick -> conversation window waiting for an ISON answer
		this.chathistoryPending = new Map();
		this.chanlist = null;
		this.labelToTemp = new Map();
		this.lastTypingSent = new Map();
		this.multilineSeq = 0;
		this.ensureBuffer("*server*", "server");
		for (const name of this.config.autojoin) this.ensureBuffer(name, "channel");
		for (const name of this.config.parted) this.ensureBuffer(name, "channel");
		for (const name of this.config.queries) this.ensureBuffer(name, "query");
		this.compileIgnores();
	}

	get uid() {
		return this.session.username;
	}
	get store() {
		return this.session.store;
	}
	get irc() {
		return this.conn;
	}
	fold(s) {
		// Before the server has told us (ISUPPORT CASEMAPPING), use what it said last time, so a
		// window opened from config gets the same key it will have once we're connected.
		if (this.conn?.isupport?.has("CASEMAPPING")) return this.conn.casefold(s);
		return (this.offlineFold ||= makeCasefold(this.config.casemapping || "rfc1459"))(String(s));
	}

	/**
	 * Once the server's CASEMAPPING is known, make every window, setting and stored message use
	 * keys folded that way. History imported from The Lounge was keyed with rfc1459 folding
	 * ([ ] \ ~ = { } | ^), but e.g. UnrealIRCd uses ascii, where "[Kel]" and "{Kel}" are different
	 * nicks — so "[Kel]"'s history was filed under "{kel}" and never found.
	 */
	syncCasemapping() {
		const mapping = this.conn?.isupport?.get("CASEMAPPING") || "rfc1459";
		if (this.config.casemapping === mapping && this.config.casemapChecked) return 0;
		const fold = this.conn.casefold;
		const rfc = makeCasefold("rfc1459");
		const names = new Map(); // old key -> display name
		for (const n of [...this.config.autojoin, ...this.config.parted, ...this.config.queries]) {
			for (const f of [rfc, (x) => String(x).toLowerCase(), fold]) names.set(f(n), n);
		}
		for (const b of this.buffers.values()) if (b.key !== "*server*") names.set(b.key, b.name);
		let moved = 0;
		const rekey = (oldKey, name) => {
			const newKey = fold(name);
			if (newKey === oldKey) return;
			this.store?.renameBuffer(this.uid, this.id, oldKey, newKey);
			if (this.config.buffers[oldKey] && !this.config.buffers[newKey]) this.config.buffers[newKey] = this.config.buffers[oldKey];
			delete this.config.buffers[oldKey];
			this.moveClearedMark(oldKey, newKey);
			const o = this.config.bufferOrder.indexOf(oldKey);
			if (o !== -1) this.config.bufferOrder[o] = newKey;
			moved++;
		};
		// Stored history whose key only differs in the characters the two foldings disagree on.
		if (this.store?.bufferKeys) {
			for (const key of this.store.bufferKeys(this.uid, this.id)) {
				if (key === "*server*" || !/[[\]\\~{}|^]/.test(key)) continue;
				let name = names.get(key);
				if (!name && !(this.conn.chanTypes || "#&").includes(key[0])) {
					// A conversation with someone: their nick as they wrote it.
					name = this.store.nicksIn(this.uid, this.id, key).find((n) => rfc(n) === rfc(key) && !this.isMe(n));
				}
				if (name) rekey(key, name);
			}
		}
		// Open windows.
		for (const b of [...this.buffers.values()]) {
			if (b.key === "*server*") continue;
			const k = fold(b.name);
			if (k === b.key) continue;
			if (this.buffers.has(k) && this.buffers.get(k) !== b) {
				// Two windows are now the same conversation: keep the one that's already right.
				this.buffers.delete(b.key);
				this.session.broadcast({ t: "buffer-remove", netId: this.id, bufId: b.id });
				continue;
			}
			const oldId = b.id;
			this.buffers.delete(b.key);
			b.key = k;
			b.id = `${this.id}/${k}`;
			this.buffers.set(k, b);
			const c = this.store?.unreadSince(this.uid, this.id, k, b.lastRead);
			if (c) Object.assign(b, { unread: c.unread, highlights: c.highlights });
			this.session.broadcast({ t: "buffer-rename", netId: this.id, oldId, buffer: this.bufferView(b) });
		}
		// People and channel members we already know (a connection that learns CASEMAPPING late,
		// e.g. after ISUPPORT was missed) are keyed by the old folding too.
		const oldUsers = this.users;
		this.users = new Map([...oldUsers.values()].map((u) => [fold(u.nick), u]));
		for (const b of this.buffers.values()) {
			if (!b.members?.size) continue;
			b.members = new Map([...b.members].map(([k, modes]) => [oldUsers.get(k) ? fold(oldUsers.get(k).nick) : k, modes]));
		}
		this.config.casemapping = mapping;
		this.config.casemapChecked = true;
		this.offlineFold = null;
		this.session.save();
		if (moved) console.log(`[casemap] ${this.session.username}/${this.config.name}: moved ${moved} conversation(s) to ${mapping} keys`);
		return moved;
	}
	get nick() {
		return this.conn?.nick || this.config.nick;
	}
	isMe(nick) {
		return !!nick && this.fold(nick) === this.fold(this.nick);
	}

	// ---------------- connection lifecycle ----------------

	connect() {
		clearTimeout(this.connectTimer);
		// Replace any previous connection properly — just dropping its listeners left the socket
		// open (and answering PINGs) forever, one more per reconnect.
		if (this.conn) {
			const old = this.conn;
			old.removeAllListeners();
			this.connectionGone(); // its "close" won't reach us now, so channels would stay joined with old members
			try {
				old.quit?.("Reconnecting");
			} catch {}
			setTimeout(() => old.socket?.destroy?.(), 2000).unref?.();
		}
		const c = this.config;
		const metadata = Object.fromEntries(Object.entries(c.metadata).filter(([, v]) => v));
		this.conn = new IrcConnection({
			host: c.host,
			port: c.port,
			tls: c.tls,
			servers: c.servers,
			rejectUnauthorized: c.rejectUnauthorized,
			nick: c.nick,
			username: c.username || c.nick,
			realname: c.realname,
			password: c.password,
			sasl: c.sasl?.account || c.sasl?.mechanism === "EXTERNAL" ? c.sasl : null,
			clientCert: c.clientCert,
			webirc: this.session.server.webircFor(this),
			metadata,
			stsPolicy: c.stsPolicy,
			tlsServername: c.tlsServername || undefined,
			stopOnRefusal: !!this.session.guest,
			allowPrivate: this.allowsPrivateServers(),
		});
		this.bindEvents();
		this.conn.connect();
	}

	/**
	 * May this network's servers be on this machine or its private network? Only if the administrator allows it
	 * (config allowPrivateServers), the account is an administrator (config admins) or the only account on this
	 * installation, or they chose the server themselves (defaultNetwork, presets). Otherwise any account
	 * could point "an IRC server" at 127.0.0.1 or the LAN and probe it.
	 */
	allowsPrivateServers() {
		const cfg = this.session.server?.config;
		if (!cfg) return true; // no server configuration (tests, tools)
		if (cfg.allowPrivateServers === true || process.env.ORIVEL_ALLOW_PRIVATE_SERVERS === "1") return true; // the variable is for the test suite and containers
		// An installation for one person (or the administrators' own accounts) is not exposed to strangers
		// pointing "an IRC server" at the machine, so a local bouncer or test server just works there
		if (Array.isArray(cfg.admins) && cfg.admins.some((n) => String(n).toLowerCase() === String(this.session.username || "").toLowerCase())) return true;
		if (this.session.server?.sessions?.size <= 1 && !this.session.guest) return true;
		const chosen = new Set();
		for (const n of [cfg.defaultNetwork, ...(Array.isArray(cfg.presets) ? cfg.presets : [])]) {
			if (!n) continue;
			for (const h of [n.host, ...(n.servers || []).map((x) => x.host)]) if (h) chosen.add(String(h).toLowerCase());
		}
		const hosts = [this.config.host, ...(this.config.servers || []).map((x) => x.host)];
		return hosts.every((h) => chosen.has(String(h).toLowerCase()));
	}

	/** Connect again after a moment (settings changed). Disconnecting or removing the network cancels it. */
	connectSoon(ms) {
		clearTimeout(this.connectTimer);
		this.connectTimer = setTimeout(() => this.connect(), ms);
	}

	/** The IRC connection ended: we're in no channel and have no modes until the next one registers. */
	connectionGone() {
		for (const b of this.buffers.values()) {
			if (b.type === "channel") {
				b.joined = false;
				b.members.clear();
				this.pushBuffer(b);
			}
		}
		this.oper = false;
		this.userModes = "";
		this.endReclaim();
		tellAddons("onDisconnect", { net: this });
	}

	disconnect(message) {
		clearTimeout(this.connectTimer);
		if (!this.conn) return;
		this.conn.quit(this.session.quitText?.(message) || message || "Orivel — a modern IRC client");
		this.setStatus("disconnected");
	}

	setStatus(status, detail) {
		this.status = status;
		this.statusDetail = detail || null;
		this.pushNetwork();
	}

	/** The channel mode for a NAMES prefix symbol: from the server's PREFIX, else the usual meaning. */
	prefixModeFor(sym) {
		const known = this.conn?.prefixModes?.find((x) => x.symbol === sym);
		if (known) return known.mode;
		return { "~": "q", "&": "a", "@": "o", "%": "h", "+": "v" }[sym] || null;
	}

	/** Modes ordered highest rank first (server's PREFIX order, then q a o h v). */
	rankModes(modes) {
		const std = ["q", "a", "o", "h", "v"];
		const srv = (this.conn?.prefixModes || []).map((x) => x.mode);
		// The server's PREFIX order when it lists the high ranks; otherwise the standard order.
		const order = [...new Set(srv.some((m) => m === "q" || m === "a") ? [...srv, ...std] : [...std, ...srv])];
		return order.filter((m) => modes.includes(m)).join("");
	}

	/**
	 * Repair member entries recorded as "~@nick" (prefix symbols kept as part of the nick) — then
	 * show them under the right rank.
	 */
	fixMemberPrefixes() {
		for (const b of this.buffers.values()) {
			if (b.type !== "channel" || !b.members?.size) continue;
			let changed = false;
			for (const [key, modes] of [...b.members]) {
				let i = 0;
				let extra = "";
				for (let m; i < key.length && (m = this.prefixModeFor(key[i])); i++) extra += m;
				if (!i || i === key.length) continue;
				b.members.delete(key);
				const real = key.slice(i);
				b.members.set(real, this.rankModes((b.members.get(real) || "") + modes + extra));
				const u = this.users?.get(key);
				if (u) {
					u.nick = u.nick.replace(/^[~&@%+]+/, "");
					this.users.delete(key);
					if (!this.users.has(real)) this.users.set(real, u);
				}
				changed = true;
			}
			if (changed) this.session.broadcast({ t: "members", netId: this.id, bufId: b.id, members: this.membersView(b) });
		}
	}

	/** Called by server/hot.js after this object's code was replaced: re-register the IRC event handlers. */
	hotAttach() {
		if (!this.conn) return;
		this.conn.removeAllListeners();
		this.bindEvents();
		this.fixMemberPrefixes();
		// Connections made by 1.5.4 or earlier after a restart never sent their MONITOR list (see onRegistered)
		// (a re-send: only real changes are announced, not everyone already known to be online)
		if (this.conn.registered && this.monitorSynced === undefined) this.syncMonitor({ keepSeen: true });
		// Guests connected by 1.5.8 or earlier: their saved avatar and notify list were looked up too early (see
		// restoreGuestProfile). Their notify key lacks the network name, which is how this recognises them.
		if (this.session.guest && this.guestAccount() && this.notifyAccount && !this.notifyAccount.includes("\0")) this.restoreGuestProfile({ force: true });
		if (this.conn.registered) tellAddons("onLogin", { net: this }); // the add-ons were loaded afresh too
	}

	bindEvents() {
		const conn = this.conn;
		conn.on("connecting", ({ host, port, tls }) => {
			this.setStatus("connecting");
			this.info(`Connecting to ${host}:${port}${tls ? " (TLS)" : ""}…`);
		});
		conn.on("socket-connected", () => this.info("Connected. Negotiating capabilities…"));
		conn.on("socket-error", (e) => this.info(`Connection error: ${e.message}`, "error"));
		conn.on("notice-local", (t) => this.info(t));
		conn.on("server-error", (t) => this.info(`Server closed the connection: ${t}`, "error"));
		conn.on("sasl", ({ success, reason }) =>
			this.info(success ? "SASL authentication succeeded" : `SASL authentication failed: ${reason}`, success ? "info" : "error"),
		);
		conn.on("sts", ({ port, duration }) => {
			if (duration === 0) this.config.stsPolicy = null;
			else if (duration) this.config.stsPolicy = { port, duration, expires: Date.now() + duration * 1000 };
			this.session.save();
		});
		conn.on("close", () => {
			// STS: the policy's expiry is rescheduled at disconnect, to then + the last advertised duration (MUST)
			const sts = this.config.stsPolicy;
			if (sts?.duration && sts.expires > Date.now()) {
				sts.expires = Date.now() + sts.duration * 1000;
				this.session.save();
			}
			this.connectionGone();
			this.setStatus("disconnected");
			this.info("Disconnected.");
		});
		conn.on("reconnecting", ({ delay, refused }) => {
			this.setStatus("reconnecting");
			const s = Math.round(delay / 1000);
			this.info(refused ? `The server refused the connection — trying again in ${s >= 120 ? Math.round(s / 60) + " min" : s + "s"}.` : `Reconnecting in ${s}s…`);
		});
		conn.on("refused", ({ reason }) => {
			this.setStatus("disconnected", reason);
			this.info(`The server refused the connection: ${reason}`, "error");
		});
		conn.on("caps-changed", () => this.pushNetwork());
		conn.on("account", () => this.onLoggedIn());
		conn.on("isupport", () => {
			this.ircNetworkName(); // remember the network name
			if (this.conn?.isupport?.has("CASEMAPPING")) this.syncCasemapping();
			if (this.conn?.isupport?.has("PREFIX")) this.fixMemberPrefixes();
			// 005 comes after 001, so on a fresh connection MONITOR support is only known now
			if (this.conn?.registered && !this.monitorSynced) this.syncMonitor();
			if (this.guestRestorePending) this.restoreGuestProfile(); // …and so is the network name (see there)
			this.pushNetwork();
		});
		conn.on("registered", () => this.onRegistered());
		conn.on("message", (msg) => this.handle(msg));
		conn.on("batch", (b) => this.handleBatch(b));
		conn.on("label", (label, payload) => this.onLabel(label, payload));
		conn.on("raw-in", (l) => this.session.raw(this.id, "in", l));
		// Never show secrets in the raw log (WEBIRC carries Orivel's gateway password).
		conn.on("raw-out", (l) => this.session.raw(this.id, "out", /^(?:@\S+ )?(PASS|AUTHENTICATE|OPER|WEBIRC|NICKSERV|NS) /i.test(l) ? l.replace(/^((?:@\S+ )?\S+) .*/, "$1 ******") : /^(?:@\S+ )?(?:PRIVMSG|NOTICE) (?:nickserv|authserv|chanserv|operserv)(?:@\S*)? /i.test(l) ? l.replace(/^((?:@\S+ )?\S+ \S+) .*/, "$1 :******") : l));
	}

	onRegistered() {
		this.setStatus("connected");
		tellAddons("onLogin", { net: this });
		this.welcomeOver = false; // until 376/422 (see restoreGuestProfile)
		const me = this.getUser(this.nick, true);
		me.self = true;
		this.conn.raw("MODE", [this.nick]);
		Object.assign(me.meta, this.config.metadata);
		if (!this.session.hasClients() && this.session.settings.autoAway) {
			this.conn.raw("AWAY", [this.session.settings.awayMessage || "Away"]);
		}
		this.startReclaim(); // before the commands: a /nick among them is your choice and ends it
		for (const raw of this.config.commands) {
			const line = raw.trim();
			if (line) handleCommand(this, this.buffers.get("*server*"), line.startsWith("/") ? line : "/" + line);
		}
		// Join in batches of channels (fewer lines, less flood). Not the ones you left: their windows stay, with
		// their history, but parting means "don't rejoin" (config.parted), including after a reconnect or restart.
		const parted = new Set(this.config.parted.map((c) => this.fold(c)));
		const chans = [...this.buffers.values()].filter((b) => b.type === "channel" && !parted.has(b.key)).map((b) => ({ name: b.name, key: b.joinKey || this.config.buffers[b.key]?.joinKey || "" }));
		for (let i = 0; i < chans.length; i += 10) {
			const group = chans.slice(i, i + 10);
			const keys = group.map((c) => c.key);
			this.conn.raw("JOIN", keys.some(Boolean) ? [group.map((c) => c.name).join(","), keys.join(",")] : [group.map((c) => c.name).join(",")]);
		}
		// Monitor the notify list and people we have open queries with. Usually ISUPPORT isn't known yet (it
		// follows 001); then the "isupport" handler does it. It's known here only on a reconnect.
		this.monitorSynced = false;
		this.syncMonitor();
		// Discover DMs we missed while disconnected.
		if (this.conn.chathistoryCap) {
			const since = this.lastSeen || Date.now() - 7 * 86400_000;
			this.conn.raw("CHATHISTORY", ["TARGETS", "timestamp=" + new Date(since).toISOString(), "timestamp=" + new Date(Date.now() + 60_000).toISOString(), "50"]);
			for (const b of this.buffers.values()) if (b.type === "query") this.fetchLatestHistory(b);
		}
	}

	syncMonitor({ keepSeen = false } = {}) {
		if (!this.conn?.isupport.has("MONITOR")) return;
		// The notify list comes first (if the server's MONITOR limit is reached, DMs lose out), then DMs.
		const seen = new Set();
		const nicks = [...(this.wantNick ? [this.wantNick] : []), ...this.notifyList, ...[...this.buffers.values()].filter((b) => b.type === "query").map((b) => b.name)].filter((n) => {
			const k = this.fold(n);
			return !seen.has(k) && seen.add(k);
		});
		if (!keepSeen || !this.notifySeen) this.notifySeen = new Map(); // what we've announced on this connection: folded nick -> online
		this.monitorSynced = true;
		this.conn.raw("MONITOR", ["C"]);
		const max = parseInt(this.conn.isupport.get("MONITOR"), 10) || 100;
		const list = nicks.slice(0, max);
		for (let i = 0; i < list.length; i += 20) this.conn.raw("MONITOR", ["+", list.slice(i, i + 20).join(",")]);
	}

	// ---------------- DM requests from strangers ----------------

	/** A conversation they started: the next message decides whether it's a request. */
	openedByThem(nick) {
		const had = this.getBuffer(nick);
		const b = this.ensureBuffer(nick, "query");
		if (!had) b.fresh = true;
		return b;
	}

	/** Someone you've had to do with: accepted, watched, allowed to call, written to before, or network services. */
	knowsSender(b) {
		return (
			/serv$/i.test(b.name) ||
			this.isOnNotify(b.name) ||
			!!this.config.dmAccepted?.includes(b.key) ||
			!!this.session.settings.callAllow?.some((c) => c.net === this.id && this.fold(c.nick) === b.key) ||
			this.store.wroteIn(this.uid, this.id, b.key)
		);
	}

	screenRequest(b, msg) {
		if (msg.self) {
			b.fresh = false;
			if (b.request) this.acceptRequest(b); // replying accepts it
			return;
		}
		if (!b.fresh || !["message", "action"].includes(msg.type)) return;
		b.fresh = false;
		if (!this.session.settings.dmRequests || this.knowsSender(b)) return;
		this.setBufferFlag(b, "request", true);
	}

	acceptRequest(b) {
		b.fresh = false;
		this.config.dmAccepted = [...(this.config.dmAccepted || []).filter((k) => k !== b.key), b.key].slice(-1000);
		this.setBufferFlag(b, "request", false);
	}

	// ---------------- taking your nick back ----------------

	/**
	 * The nick was in use while connecting, so we're "nick_". Watch for it to come free (MONITOR, a quit or
	 * nick change we can see, or else an occasional try) and take it. Only for that case: never to undo a
	 * rename by services or one you made yourself.
	 */
	startReclaim() {
		this.endReclaim();
		const want = this.config.nick;
		if (this.config.keepNick === false || !(this.conn.nickAttempt > 0) || this.fold(this.conn.nick) === this.fold(want)) return;
		this.wantNick = want;
		this.reclaimTimer = setInterval(() => {
			if (!this.conn?.isupport.has("MONITOR")) this.tryReclaim();
		}, 60_000);
		this.reclaimTimer.unref?.();
		this.info(`${want} is in use, so you're ${this.conn.nick} for now. You'll get ${want} back when it's free.`);
	}

	tryReclaim() {
		if (!this.wantNick || !this.conn?.registered || Date.now() - (this.reclaimAsked || 0) < 5000) return;
		this.reclaimAsked = Date.now();
		this.conn.raw("NICK", [this.wantNick]);
	}

	isWanted(nick) {
		return !!this.wantNick && this.fold(nick) === this.fold(this.wantNick);
	}

	endReclaim() {
		clearInterval(this.reclaimTimer);
		const want = this.wantNick;
		this.wantNick = null;
		this.reclaimAsked = 0;
		if (want && this.conn?.registered && this.conn.isupport.has("MONITOR") && !this.isOnNotify(want) && !this.getBuffer(want)) this.conn.raw("MONITOR", ["-", want]);
	}

	/** Got it back. Without SASL, a NickServ identify sent while we were "nick_" may not have counted. */
	reclaimed(nick) {
		this.endReclaim();
		this.info(`You're ${nick} again.`);
		if (this.conn.account) return;
		for (const raw of this.config.commands) {
			const line = raw.trim().replace(/^\//, "");
			if (/^(?:(?:msg|privmsg|quote|raw)\s+)?(?:nickserv|ns)\s+(?:identify|id)\b/i.test(line)) handleCommand(this, this.buffers.get("*server*"), "/" + line);
		}
	}

	/** Kicked: go back after a moment if asked to, but never fight a channel that keeps removing you. */
	rejoinLater(buf) {
		if (!this.config.rejoinOnKick) return;
		const log = (this.kickLog ||= new Map());
		const times = (log.get(buf.key) || []).filter((t) => Date.now() - t < 600_000);
		log.set(buf.key, [...times, Date.now()]);
		if (times.length >= 2) return this.info("Kicked three times in ten minutes: not rejoining.", "info", buf);
		const conn = this.conn;
		setTimeout(() => {
			if (this.conn !== conn || !conn.registered || this.buffers.get(buf.key) !== buf || buf.joined) return;
			const key = buf.joinKey || this.config.buffers[buf.key]?.joinKey;
			conn.raw("JOIN", key ? [buf.name, key] : [buf.name]);
		}, 5000).unref?.();
	}

	// ---------------- notify list (mIRC's "notify": tell me when friends come and go) ----------------

	get notifyList() {
		return (this.config.notify ||= []); // ||= for objects from before 1.4.46 (hot updates)
	}

	/** Accounts: saved with the user's networks. Guests: saved by the server for their registered account. */
	saveNotify() {
		if (this.session.guest) this.session.server?.saveGuestNotify?.(this, this.notifyList);
		else this.session.save();
	}

	isOnNotify(nick) {
		const k = this.fold(nick);
		return this.notifyList.some((n) => this.fold(n) === k);
	}

	/** Add a nick: kept with the network, watched with MONITOR. Returns an error string or null. */
	notifyAdd(nick) {
		const guest = this.session.guest;
		if (guest && !this.guestAccount()) return "Log in to your registered nickname first (its password when joining, or /msg NickServ IDENTIFY <password>). Your notify list is then kept for that account.";
		if (!nick || /[\s,*?!@]/.test(nick) || nick.length > 64) return "That isn't a nickname";
		if (this.isOnNotify(nick)) return `${nick} is already on your notify list`;
		const max = guest ? 100 : 500;
		if (this.notifyList.length >= max) return `Your notify list is full (${max})`;
		if (guest && this.session.guestAllow?.("notify", 30, 60_000) === false) return "Too many changes — wait a minute";
		this.notifyList.push(nick);
		this.saveNotify();
		this.pushNetwork();
		if (this.conn?.registered && this.conn.isupport.has("MONITOR")) this.conn.raw("MONITOR", ["+", nick]);
		return null;
	}

	notifyRemove(nick) {
		if (!this.isOnNotify(nick)) return `${nick} isn't on your notify list`;
		const k = this.fold(nick);
		this.config.notify = this.notifyList.filter((n) => this.fold(n) !== k);
		this.notifySeen?.delete(k);
		this.saveNotify();
		this.pushNetwork();
		// Still watched while there's a DM with them (presence dot), otherwise let it go.
		if (this.conn?.registered && this.conn.isupport.has("MONITOR") && !this.buffers.has(k)) this.conn.raw("MONITOR", ["-", nick]);
		return null;
	}

	/** MONITOR said someone came online / went offline: announce it if they're on the notify list. */
	notifyPresence(nick, online) {
		if (!this.isOnNotify(nick)) return;
		const k = this.fold(nick);
		const seen = (this.notifySeen ||= new Map());
		const before = seen.get(k);
		seen.set(k, online);
		if (before === online || (before === undefined && !online)) return; // only changes (and "online" when we connect)
		const server = this.buffers.get("*server*");
		if (!server) return;
		// Online is a highlight (sound, desktop and phone notifications); offline is just noted.
		this.addMessage(server, { time: Date.now(), type: "notify", nick, text: online ? `${nick} is online` : `${nick} has gone offline`, highlight: online || undefined });
	}

	// ---------------- buffers & users ----------------

	bufferKey(name) {
		return this.fold(name);
	}

	ensureBuffer(name, type) {
		const key = name === "*server*" ? "*server*" : this.bufferKey(name);
		let b = this.buffers.get(key);
		if (b) return b;
		const saved = this.config.buffers[key] || {};
		b = {
			id: `${this.id}/${key}`,
			key,
			name,
			type,
			topic: "",
			topicBy: null,
			modes: "",
			members: new Map(), // folded nick -> prefix modes string
			joined: false,
			// No read position saved (closed by an older version, which dropped it): treat what's already
			// stored as read, or a reopened conversation shows hundreds of unread for one new message.
			lastRead: saved.lastRead || (key !== "*server*" && this.store && this.uid ? (this.store.newestTime?.(this.uid, this.id, key) || 0) : 0),
			muted: !!saved.muted,
			notifyAll: !!saved.notifyAll,
			request: !!saved.request, // a DM from a stranger, waiting for you to accept it
			pinned: !!saved.pinned,
			meta: {},
			unread: 0,
			highlights: 0,
		};
		if (this.store && this.uid) {
			const counts = this.store.unreadSince(this.uid, this.id, key, b.lastRead);
			b.unread = counts.unread;
			b.highlights = counts.highlights;
		}
		this.buffers.set(key, b);
		if (type === "query" && !this.config.queries.some((q) => this.fold(q) === key)) {
			this.config.queries.push(name);
			this.session.save();
			if (this.conn?.registered && this.conn.isupport.has("MONITOR")) this.conn.raw("MONITOR", ["+", name]);
		}
		this.pushBuffer(b);
		return b;
	}

	/**
	 * Logged in to an account. A guest has no profile of their own between visits, so put back the
	 * avatar they uploaded for this account last time (see OrivelServer.apiAvatar).
	 */
	onLoggedIn() {
		this.pushNetwork(); // the page shows the account (and, for guests, whether the notify list is available)
		this.session.layoutsChanged?.(); // "layouts": "registered" offers them once a guest is logged in
		if (this.conn?.registered) tellAddons("onLogin", { net: this }); // (otherwise onRegistered does)
		if (!this.session.guest) return;
		// SASL logs in before registration completes; publish once we're registered.
		if (!this.conn?.registered) return void this.conn?.once("registered", () => this.onLoggedIn());
		this.restoreGuestProfile();
	}

	/**
	 * The avatar and notify list a guest kept for this account are filed under the account AND the IRC network's
	 * name (ISUPPORT NETWORK). That arrives in 005, after 001 ("registered"), so on a fresh connection the lookup
	 * has to wait for it; looking up too early used the server's hostname instead and found nothing, so a guest's
	 * saved avatar and notify list never came back. `force` = the welcome burst ended (376/422) and there's still
	 * no NETWORK: a server that doesn't send one, so the hostname is the right key after all.
	 */
	restoreGuestProfile({ force = false } = {}) {
		if (!this.session.guest || !this.conn?.registered || !this.guestAccount()) return;
		if (!this.ircNetworkName() && !force && !this.welcomeOver) {
			this.guestRestorePending = true;
			return;
		}
		this.guestRestorePending = false;
		this.loadGuestNotify();
		if (this.config.metadata?.avatar) return;
		const url = this.session.server?.storedAvatar?.(this);
		if (url) this.setMetadata("avatar", url);
	}

	/** A guest's registered account, or null (guests only keep things, like the notify list, per account). */
	guestAccount() {
		const a = this.conn?.account;
		return a && a !== "*" ? a : null;
	}

	/**
	 * Guests logged in to a registered nick get the notify list they kept for that account last time
	 * (stored by the server per account, like their avatar). Logging out, or into another account,
	 * swaps it.
	 */
	loadGuestNotify() {
		const account = this.guestAccount();
		const key = account ? account + "\0" + (this.ircNetworkName() || this.config.host) : null;
		if (key === (this.notifyAccount || null)) return;
		this.notifyAccount = key;
		this.config.notify = account ? this.session.server?.loadGuestNotify?.(this) || [] : [];
		this.pushNetwork();
		if (this.conn?.registered) this.syncMonitor();
	}

	getBuffer(name) {
		return this.buffers.get(this.bufferKey(name));
	}

	/**
	 * Guests: may they open a new conversation called `name`? Returns why not, or null. Buffers live
	 * in memory with no IRC traffic needed to make one, so without a cap a single guest could fill the
	 * process's memory and take every user's connection down with it.
	 */
	guestNewBufferError(name) {
		if (!this.session.guest || this.getBuffer(name)) return null;
		if (String(name).length > 64) return "That name is too long";
		const max = this.session.server?.config?.guest?.maxConversations ?? 30;
		if ([...this.buffers.values()].filter((b) => b.type !== "server").length >= max) return `Guest chat is limited to ${max} conversations — close one first`;
		if (this.session.guestAllow?.("open", 10, 10_000) === false) return "You're opening conversations too quickly — wait a moment";
		return null;
	}

	removeBuffer(b) {
		this.buffers.delete(b.key);
		if (b.type === "channel") {
			this.config.autojoin = this.config.autojoin.filter((c) => this.fold(c) !== b.key);
			this.config.parted = this.config.parted.filter((c) => this.fold(c) !== b.key);
		}
		if (b.type === "query") {
			this.config.queries = this.config.queries.filter((c) => this.fold(c) !== b.key);
			if (this.conn?.registered && this.conn.isupport.has("MONITOR") && !this.isOnNotify(b.name)) this.conn.raw("MONITOR", ["-", b.name]); // the notify list keeps watching
		}
		// Keep only the read position: reopening it (they write again, you rejoin) mustn't count its whole
		// stored history as unread.
		const lastRead = this.config.buffers[b.key]?.lastRead || b.lastRead;
		if (lastRead) this.config.buffers[b.key] = { lastRead };
		else delete this.config.buffers[b.key];
		this.session.save();
		this.session.broadcast({ t: "buffer-remove", netId: this.id, bufId: b.id });
		// The browser's copy of the network (Settings → network → "Channels to join") must lose it too: saving that
		// form with a stale list used to put a closed channel back on the auto-join list.
		this.pushNetwork();
	}

	/**
	 * Close many direct-message buffers at once. History stays in the database (and search);
	 * reopening a DM brings it back. Returns { count, names }.
	 */
	closeQueries({ olderThanDays = 0, keepPinned = true, keepUnread = true, dryRun = false } = {}) {
		const cutoff = olderThanDays > 0 ? Date.now() - olderThanDays * 86400_000 : Infinity;
		const victims = [...this.buffers.values()].filter((b) => {
			if (b.type !== "query") return false;
			if (keepPinned && b.pinned) return false;
			if (keepUnread && (b.unread > 0 || b.highlights > 0)) return false;
			if (cutoff !== Infinity) {
				const last = this.store.latestTime(this.uid, this.id, b.key) || 0;
				if (last >= cutoff) return false;
			}
			return true;
		});
		if (dryRun || !victims.length) return { count: victims.length, names: victims.map((b) => b.name) };
		const keys = new Set(victims.map((b) => b.key));
		for (const b of victims) this.buffers.delete(b.key);
		this.config.queries = this.config.queries.filter((q) => !keys.has(this.fold(q)));
		// keep each DM's read position so reopening one doesn't mark its history unread
		this.session.save();
		for (const b of victims) this.session.broadcast({ t: "buffer-remove", netId: this.id, bufId: b.id });
		if (this.conn?.registered) this.syncMonitor();
		return { count: victims.length, names: victims.map((b) => b.name) };
	}

	getUser(nick, create = false) {
		const key = this.fold(nick);
		let u = this.users.get(key);
		if (!u && create) {
			u = { nick, user: null, host: null, account: null, realname: null, away: null, bot: false, meta: {}, online: null };
			this.users.set(key, u);
		}
		return u;
	}

	/** Update a user from a message prefix + account-tag. */
	touchUser(msg) {
		if (!msg.nick || (msg.prefix && !msg.prefix.includes("!") && !msg.prefix.includes("@") && msg.prefix.includes("."))) return null;
		const u = this.getUser(msg.nick, true);
		let changed = false;
		if (msg.user && u.user !== msg.user) {
			u.user = msg.user;
			changed = true;
		}
		if (msg.host && u.host !== msg.host) {
			u.host = msg.host;
			changed = true;
		}
		if (this.conn?.has("account-tag") && "account" in msg.tags && u.account !== msg.tags.account) {
			u.account = msg.tags.account;
			changed = true;
		}
		const bot = "bot" in msg.tags || "draft/bot" in msg.tags;
		if (bot && !u.bot) {
			u.bot = true;
			changed = true;
		}
		if (changed) this.pushUser(u);
		return u;
	}

	userView(u) {
		// IRC gave no avatar: another Orivel user here may be this nick (see peerMetadata in index.js).
		let meta = u.meta;
		let fromPeer = false;
		// Your own entry can lose its profile (a record made fresh, a metadata event clearing it) while Settings,
		// which reads the saved profile, still has it: the chat then showed initials. Saved values fill the gaps.
		if (this.isMe(u.nick) && this.config.metadata) meta = { ...this.config.metadata, ...u.meta };
		// That Orivel user's own saved profile is current, while what IRC told us may be old: metadata changes only
		// reach people who share a channel with them, so an avatar changed while you weren't in one stayed stale here.
		// (The peer is connected with this nick on the same IRC network right now, so it is them.)
		if (!this.isMe(u.nick)) {
			const peer = this.session.server?.peerMetadata?.(this, u.nick);
			if (peer) {
				const mine = Object.fromEntries(Object.entries(peer).filter(([, v]) => v));
				fromPeer = !!mine.avatar && mine.avatar !== u.meta?.avatar;
				meta = { ...u.meta, ...mine };
			}
		}
		return {
			nick: u.nick,
			user: u.user,
			host: u.host,
			ip: u.ip || undefined,
			realHost: u.realHost || undefined,
			account: u.account,
			realname: u.realname,
			away: u.away,
			bot: u.bot,
			online: u.online,
			oper: !!u.oper,
			meta,
			avatar: this.session.server.avatarUrl(meta.avatar || irccloudAvatar(u.user)),
			avatarSource: fromPeer ? "orivel" : meta.avatar ? "metadata" : irccloudAvatar(u.user) ? "irccloud" : null,
			self: this.isMe(u.nick),
		};
	}

	/** Remove users that share no buffer with us (keeps memory bounded on big networks). */
	gcUser(nick) {
		const key = this.fold(nick);
		if (this.isMe(nick)) return;
		if (this.isOnNotify(nick)) return; // MONITOR keeps telling us about them: keep their online/offline
		for (const b of this.buffers.values()) {
			if (b.members.has(key) || (b.type === "query" && b.key === key)) return;
		}
		this.users.delete(key);
	}

	// ---------------- push to browser clients ----------------

	summary() {
		const c = this.conn;
		return {
			id: this.id,
			name: this.config.name,
			status: this.status,
			statusDetail: this.statusDetail,
			oper: !!this.oper,
			userModes: this.userModes || "",
			ircd: this.ircdVersion || null,
			nick: this.nick,
			account: c?.account || null,
			caps: c ? [...c.caps.enabled].sort() : [],
			availableCaps: c ? Object.fromEntries(c.caps.available) : {},
			isupport: c ? Object.fromEntries(c.isupport) : {},
			metadataCap: c?.metadataCap || null,
			features: this.features(),
			config: this.publicConfig(),
			addons: this.addonData || {}, // (objects from before this existed don't have it)
		};
	}

	/** What an add-on (server/addons.js) shows on the pages for this network; null: nothing. */
	setAddonData(name, data) {
		const had = this.addonData?.[name];
		if (data == null && had == null) return;
		this.addonData = { ...this.addonData, [name]: data ?? undefined };
		this.session.broadcast({ t: "addon-data", netId: this.id, name, data: data ?? null });
	}

	features() {
		const c = this.conn;
		if (!c) return {};
		const tagsOk = c.has("message-tags");
		return {
			avatars: !!c.metadataCap,
			typing: tagsOk && this.canSendTag("typing"),
			reactions: tagsOk && this.canSendTag("draft/react"),
			replies: tagsOk && (this.canSendTag("reply") || this.canSendTag("draft/reply")),
			redaction: c.has("draft/message-redaction"),
			// "Delete for everyone" between Orivel users when the server has no message-redaction
			orivelDelete: !c.has("draft/message-redaction"),
			readMarker: c.has("draft/read-marker"),
			chathistory: !!c.chathistoryCap,
			multiline: c.has("draft/multiline"),
			monitor: c.isupport.has("MONITOR"),
			registration: c.caps.available.has("draft/account-registration"),
			bot: c.isupport.get("BOT") || null,
		};
	}

	publicConfig() {
		const { sasl, password, clientCert, ...rest } = this.config;
		return {
			...rest,
			buffers: undefined,
			sasl: { mechanism: sasl?.mechanism || "AUTO", account: sasl?.account || "", hasPassword: !!sasl?.password },
			hasPassword: !!password,
			hasClientCert: !!clientCert,
		};
	}

	bufferView(b) {
		return {
			id: b.id,
			netId: this.id,
			name: b.name,
			type: b.type,
			topic: b.topic,
			topicBy: b.topicBy,
			modes: b.modes,
			joined: b.joined,
			lastRead: b.lastRead,
			unread: b.unread,
			highlights: b.highlights,
			muted: b.muted,
			notifyAll: !!b.notifyAll,
			request: !!b.request,
			pinned: b.pinned,
			memberCount: b.members.size,
			meta: b.meta,
			avatar: b.meta.avatar ? this.session.server.avatarUrl(b.meta.avatar) : null,
		};
	}

	membersView(b) {
		const out = [];
		for (const [key, modes] of b.members) {
			const u = this.users.get(key);
			if (u) out.push({ ...this.userView(u), modes });
		}
		return out;
	}

	pushNetwork() {
		this.session.broadcast({ t: "network", network: this.summary() });
	}
	pushBuffer(b) {
		this.session.broadcast({ t: "buffer", netId: this.id, buffer: this.bufferView(b) });
	}
	pushMembers(b) {
		this.session.broadcast({ t: "members", netId: this.id, bufId: b.id, members: this.membersView(b) });
	}
	pushUser(u) {
		if (this.users.size > 5000) return; // avoid storms on huge channels; members refresh covers it
		this.session.broadcast({ t: "user", netId: this.id, user: this.userView(u) });
	}

	// ---------------- message creation ----------------

	/** When this conversation's history was last cleared (0: never). */
	clearedAt(key) {
		return this.config.cleared?.[key] || 0;
	}

	moveClearedMark(from, to) {
		const at = this.clearedAt(from);
		if (!at) return;
		this.config.cleared[to] = Math.max(at, this.clearedAt(to));
		delete this.config.cleared[from];
	}

	/**
	 * "Clear history": delete this user's stored copy of one conversation. The IRC server may still hold
	 * it (CHATHISTORY, or playback on join), so remember when, and never take anything older back.
	 */
	clearHistory(buf) {
		// A server clock ahead of ours mustn't leave the newest message on the wrong side of the mark.
		const at = Math.max(Date.now(), this.store.latestTime(this.uid, this.id, buf.key) || 0);
		this.setRead(buf, at, { by: "Clear history" }); // before deleting: the read marker needs a real message's time
		this.store.deleteBuffer(this.uid, this.id, buf.key);
		const marks = Object.entries({ ...this.config.cleared, [buf.key]: at }).sort((a, b) => b[1] - a[1]);
		this.config.cleared = Object.fromEntries(marks.slice(0, 500));
		buf.unread = 0;
		buf.highlights = 0;
		this.session.save();
		this.session.broadcast({ t: "buffer-clear", netId: this.id, bufId: buf.id });
		this.pushBuffer(buf);
	}

	/** Create, store and broadcast a message in a buffer. */
	addMessage(b, m, { history = false, silent = false } = {}) {
		const msg = {
			id: m.id || "l-" + randomId(),
			time: m.time ?? Date.now(),
			type: m.type,
			nick: m.nick ?? null,
			user: m.user ?? undefined,
			host: m.host ?? undefined,
			account: m.account ?? undefined,
			text: m.text ?? "",
			self: m.self || undefined,
			highlight: m.highlight || undefined,
			replyTo: m.replyTo || undefined,
			bot: m.bot || undefined,
			extra: m.extra || undefined,
			tempId: m.tempId || undefined,
			statusmsg: m.statusmsg || undefined,
		};
		if (this.removed) return null; // the network was removed: nothing more is stored, logged or shown
		if (history && msg.time <= this.clearedAt(b.key)) return null; // replay of something you cleared
		if (b.type === "query" && (b.fresh || b.request)) this.screenRequest(b, msg); // before it's stored
		const isNew = this.store.insert(this.uid, this.id, b.key, msg);
		if (!isNew) return null;
		this.session.textLog?.(this, b.key, msg);
		if (history && msg.time <= b.lastRead) {
			// already read — don't count
		} else if (["message", "action", "notice"].includes(msg.type) && !msg.self) {
			if (msg.time > b.lastRead) {
				b.unread++;
				if (msg.highlight) b.highlights++;
			}
		}
		if (!silent) {
			this.session.broadcast({ t: "msg", netId: this.id, bufId: b.id, msg, history });
			if ((msg.highlight || ((b.type === "query" || b.notifyAll) && ["message", "action"].includes(msg.type))) && !msg.self && !b.muted && !b.request && !history) this.session.notifyHighlight(this, b, msg);
		}
		this.lastSeen = Math.max(this.lastSeen || 0, msg.time);
		if (!silent) this.shownCount = (this.shownCount || 0) + 1;
		return msg;
	}

	/** Say in a conversation window whether that person is online right now (quietly, with ISON). */
	checkPresence(buf) {
		if (!this.conn?.registered || buf.type !== "query") return;
		this.presencePending.set(this.fold(buf.name), buf);
		this.conn.raw("ISON", [buf.name]);
	}

	info(text, type = "info", b = null) {
		const buf = b || this.buffers.get("*server*");
		return this.addMessage(buf, { type, text });
	}

	isHighlight(text, nick, buf = null, msg = null, { rulesOnly = false } = {}) {
		if (!text || this.isMe(nick)) return false;
		const st = this.session.settings || {};
		const match = (this.session.highlighter ||= compileHighlighter({
			rules: st.highlightRules?.length ? st.highlightRules : rulesFromWords(st.highlightWords),
			exceptions: st.highlightExceptions,
			highlightNick: st.highlightNick !== false,
		}));
		return match(text, {
			myNick: this.nick,
			fromNick: nick,
			fromMask: msg ? `${nick}!${msg.user || "*"}@${msg.host || "*"}` : null,
			channel: buf?.name,
			networkId: this.id,
			rulesOnly,
		}).length > 0;
	}

	/** A line the user asked never to see ("Hidden lines" in settings). Your own lines are never hidden. */
	isHiddenText(text, msg, bufName) {
		if (text && tellAddons("onHideLine", { net: this, nick: msg.nick, user: msg.user, host: msg.host, channel: bufName, text })) return true;
		const st = this.session.settings || {};
		if (!st.hideRules?.length || !text) return false;
		const hide = (this.session.hider ||= compileHider(st.hideRules));
		return hide(text, { fromNick: msg.nick, fromMask: `${msg.nick}!${msg.user || "*"}@${msg.host || "*"}`, channel: bufName, networkId: this.id });
	}

	compileIgnores() {
		this.config.ignores = this.config.ignores.slice(0, 200);
		this.ignoreRes = this.config.ignores.map((p) => globToRegExp(p.includes("!") || p.includes("@") ? p : `${p}!*@*`));
	}

	isIgnored(msg) {
		if (!this.ignoreRes.length || !msg.nick) return false;
		const mask = `${msg.nick}!${msg.user || "*"}@${msg.host || "*"}`;
		return this.ignoreRes.some((re) => re.test(mask));
	}

	/**
	 * The tags that say which message a reply or reaction is for. The ratified name is +reply
	 * (https://ircv3.net/specs/client-tags/reply), and the react draft says reactions MUST use it
	 * (https://ircv3.net/specs/client-tags/react). Clients from before ratification only read +draft/reply,
	 * so both go out, each only if the server's CLIENTTAGDENY lets it through.
	 */
	replyTags(msgid) {
		const tags = {};
		if (this.canSendTag("reply")) tags["+reply"] = msgid;
		if (this.canSendTag("draft/reply")) tags["+draft/reply"] = msgid;
		return tags;
	}

	canSendTag(tag) {
		const deny = this.conn?.isupport.get("CLIENTTAGDENY");
		if (!deny) return true;
		const name = tag.replace(/^\+/, "");
		let allowed = true;
		for (const tok of deny.split(",")) {
			if (tok === "*") allowed = false;
			else if (tok === "-" + name) allowed = true;
			else if (tok === name) allowed = false;
		}
		return allowed;
	}

	// ---------------- batches ----------------

	handleBatch(b, opts = {}) {
		// The answer to a reply lookup is shown on the "replying to…" line only, never imported (onLabel takes it)
		if (b.label && (this.msgLookups?.has(b.label) || this.msgLookupsDone?.has(b.label))) return;
		const type = b.type;
		if (type === "chathistory" || type === "draft/chathistory") {
			this.importHistory(b);
			return;
		}
		if (type === "draft/chathistory-targets") {
			for (const m of b.messages) {
				if (m.command === "CHATHISTORY" && m.params[0] === "TARGETS") {
					const target = m.params[1];
					if (!this.conn.isChannel(target) && !this.isMe(target) && !this.getBuffer(target)) {
						const buf = this.openedByThem(target);
						this.fetchLatestHistory(buf);
					}
				}
			}
			return;
		}
		if (type === "draft/multiline") {
			this.handleMultiline(b, opts);
			return;
		}
		// netsplit, netjoin, labeled-response, metadata, etc: process in order
		const inner = b.type === "labeled-response" ? { ...opts, label: b.label } : opts;
		for (const m of b.messages) {
			if (m.batch) this.handleBatch(m.batch, inner);
			else this.handle(m, inner);
		}
	}

	handleMultiline(b, opts) {
		const lines = b.messages.filter((m) => !m.batch && (m.command === "PRIVMSG" || m.command === "NOTICE"));
		if (!lines.length) return;
		let text = "";
		lines.forEach((m, i) => {
			if (i > 0 && !("draft/multiline-concat" in m.tags)) text += "\n";
			text += m.params[1] ?? "";
		});
		const first = lines[0];
		const combined = {
			...first,
			tags: { ...first.tags, ...b.tags, msgid: b.tags.msgid || first.tags.msgid, time: b.tags.time || first.tags.time },
			params: [b.params[0] || first.params[0], text],
			time: b.tags.time ? new Date(b.tags.time) : first.time,
		};
		this.handle(combined, { ...opts, label: b.label });
	}

	importHistory(b) {
		const target = b.params[0];
		const pending = target ? this.chathistoryPending.get(this.fold(target)) : null;
		let count = 0;
		const collected = [];
		const walk = (batch) => {
			for (const m of batch.messages) {
				if (m.batch) {
					if (m.batch.type === "draft/multiline") {
						const before = collected.length;
						this.handleMultiline(m.batch, { history: true, collect: collected });
						count += collected.length - before;
					} else walk(m.batch);
					continue;
				}
				const before = collected.length;
				this.handle(m, { history: true, collect: collected });
				count += collected.length - before;
			}
		};
		walk(b);
		// Send history as one chunk per buffer
		const byBuf = new Map();
		for (const { buf, msg } of collected) {
			if (!byBuf.has(buf)) byBuf.set(buf, []);
			byBuf.get(buf).push(msg);
		}
		for (const [buf, msgs] of byBuf) {
			this.session.broadcast({ t: "msgs", netId: this.id, bufId: buf.id, msgs, history: true });
			this.pushBuffer(buf);
		}
		if (pending) {
			this.chathistoryPending.delete(this.fold(target));
			pending.resolve(count);
		}
	}

	fetchLatestHistory(b) {
		if (!this.conn?.chathistoryCap || b.type === "server") return;
		if (this.session.guestAllow?.("history", 30, 60_000) === false) return;
		const latest = this.store.latestTime(this.uid, this.id, b.key) || this.clearedAt(b.key);
		const limit = parseInt(this.conn.isupport.get("CHATHISTORY"), 10) || HISTORY_LIMIT;
		const ref = latest ? "timestamp=" + new Date(latest).toISOString() : "*";
		this.conn.raw("CHATHISTORY", ["LATEST", b.name, ref, String(Math.min(limit, HISTORY_LIMIT))]);
	}

	/** Ask the server for history older than `before`. Resolves with number of new messages. */
	fetchOlderHistory(b, before) {
		if (!this.conn?.chathistoryCap || !this.conn.registered || b.type === "server") return Promise.resolve(0);
		const cleared = this.clearedAt(b.key);
		if (cleared && before <= cleared + 1) return Promise.resolve(0);
		const key = this.fold(b.name);
		if (this.chathistoryPending.has(key)) return this.chathistoryPending.get(key).promise;
		if (this.session.guestAllow?.("history", 30, 60_000) === false) return Promise.resolve(0);
		let resolve;
		const promise = new Promise((r) => (resolve = r));
		const timer = setTimeout(() => {
			this.chathistoryPending.delete(key);
			resolve(0);
		}, 10_000);
		this.chathistoryPending.set(key, {
			promise,
			resolve: (n) => {
				clearTimeout(timer);
				resolve(n);
			},
		});
		const limit = parseInt(this.conn.isupport.get("CHATHISTORY"), 10) || 100;
		this.conn.raw("CHATHISTORY", ["BEFORE", b.name, "timestamp=" + new Date(before).toISOString(), String(Math.min(limit, 100))]);
		return promise;
	}

	/**
	 * Find a message a reply points at, for the "replying to…" line when it isn't loaded in the window.
	 * Our own history first; then, in a channel, the server's (CHATHISTORY AROUND msgid=, labeled so the
	 * answer can be told apart from ordinary history and isn't imported: one line from days ago would sit
	 * alone above the loaded window). UnrealIRCd 6.2.8 (history_backend_mem.c hbm_return_around) answers
	 * AROUND with the message and its neighbours, or an empty batch when it isn't kept (channel not +H, too
	 * old); non-members get FAIL. Resolves with { msg } or { msg: null }.
	 */
	async lookupMessage(buf, msgid) {
		msgid = String(msgid || "");
		if (!buf || !/^[\x21-\x7e]{1,128}$/.test(msgid)) return { msg: null };
		const found = this.store.get(this.uid, this.id, msgid);
		if (found?.msg && found.buf === buf.key) return { msg: found.msg };
		if (found?.locked) return { msg: null, locked: true };
		this.msgLookupCache ||= new Map();
		const key = buf.key + "\n" + msgid;
		const cached = this.msgLookupCache.get(key);
		if (cached && (cached.msg || Date.now() - cached.at < 10 * 60_000)) return { msg: cached.msg };
		const c = this.conn;
		if (buf.type !== "channel" || !c?.registered || !c.chathistoryCap || !c.has("labeled-response")) return { msg: null };
		if (this.session.guestAllow?.("history", 30, 60_000) === false) return { msg: null };
		const label = "R" + (++c.labelCounter).toString(36);
		this.msgLookups ||= new Map();
		const msg = await new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.msgLookups.delete(label);
				resolve(null);
			}, 8000);
			timer.unref?.();
			this.msgLookups.set(label, {
				msgid,
				resolve: (m) => {
					clearTimeout(timer);
					this.msgLookups.delete(label);
					// Remembered for a minute: a batch carrying this label may still be on its way inside another one
					(this.msgLookupsDone ||= new Map()).set(label, Date.now());
					for (const [l, at] of this.msgLookupsDone) if (Date.now() - at > 60_000) this.msgLookupsDone.delete(l);
					resolve(m);
				},
			});
			c.raw("CHATHISTORY", ["AROUND", buf.name, "msgid=" + msgid, "3"], { label });
		});
		this.msgLookupCache.set(key, { msg, at: Date.now() });
		if (this.msgLookupCache.size > 200) this.msgLookupCache.delete(this.msgLookupCache.keys().next().value);
		return { msg };
	}

	/** The message with this msgid in a history batch (nested batches and multiline included), shaped for display. */
	findInBatch(b, msgid) {
		for (const m of b.messages) {
			if (m.batch) {
				if (m.batch.type === "draft/multiline" && m.batch.tags?.msgid === msgid) {
					const lines = m.batch.messages.filter((x) => !x.batch && (x.command === "PRIVMSG" || x.command === "NOTICE"));
					if (!lines.length) continue;
					const text = lines.map((x, i) => (i > 0 && !("draft/multiline-concat" in x.tags) ? "\n" : "") + (x.params[1] ?? "")).join("");
					return this.lookupShape({ ...lines[0], tags: { ...lines[0].tags, ...m.batch.tags }, params: [lines[0].params[0], text] });
				}
				const inner = this.findInBatch(m.batch, msgid);
				if (inner) return inner;
				continue;
			}
			if ((m.command === "PRIVMSG" || m.command === "NOTICE") && m.tags?.msgid === msgid) return this.lookupShape(m);
		}
		return null;
	}

	lookupShape(m) {
		let text = String(m.params[1] ?? "");
		const action = /^\x01ACTION /.test(text);
		if (action) text = text.slice(8).replace(/\x01$/, "");
		return { id: m.tags.msgid, time: m.time?.getTime?.() ?? (Date.parse(m.tags.time) || Date.now()), type: action ? "action" : m.command === "NOTICE" ? "notice" : "message", nick: m.nick || "", text: text.slice(0, 2000), fromServer: true };
	}

	onLabel(label, payload) {
		const look = this.msgLookups?.get(label);
		if (look) look.resolve(payload?.messages ? this.findInBatch(payload, look.msgid) : null); // FAIL or ACK: nothing found
		const req = this.requests?.get(label);
		if (req) this.finishRequest(req, payload);
		const temp = this.labelToTemp.get(label);
		if (!temp) return;
		this.labelToTemp.delete(label);
		// If the echo arrived inside a labeled batch the tempId was already attached in handle().
	}

	// ---------------- every command gets a result ----------------
	// A command typed by the user is tagged (IRCv3 labeled-response) so we know which replies are
	// its answer. Replies Orivel normally absorbs (WHO, NAMES, MODE, ban lists…) are then shown too,
	// "accepted, no reply" is said when the server only acknowledges, and silence is reported.
	// Without labeled-response, replies within a few seconds are treated the same way.

	/** Call when sending a user's command; returns tags to send with it. */
	trackRequest(what, buf) {
		this.requests ||= new Map();
		const req = { what: what.trim().slice(0, 120), buf: buf || this.buffers.get("*server*"), shown: false, started: Date.now() };
		// Commands for services (/cs, /ns… — IRCd aliases): the answer is a notice from the service,
		// which carries no label (the IRCd forwards the command; services reply on their own).
		const cmd = (/^\/(\S+)/.exec(req.what)?.[1] || "").toLowerCase();
		req.service = SERVICE_ALIASES[cmd] || (/^[a-z]+serv$/.test(cmd) ? cmd : null);
		let tags = null;
		if (this.conn?.has("labeled-response")) {
			req.label = "U" + (++this.conn.labelCounter).toString(36);
			this.requests.set(req.label, req);
			tags = { label: req.label };
		} else {
			req.until = Date.now() + 8000;
			this.unlabeledRequest = req;
		}
		req.timer = setTimeout(() => this.finishRequest(req, null), this.requestTimeoutMs ?? 8000);
		req.timer.unref?.();
		return tags;
	}

	requestFor(msg, opts) {
		const label = msg.tags?.label || opts.label;
		if (label) return this.requests?.get(label) || null;
		if ((msg.command === "NOTICE" || msg.command === "PRIVMSG") && msg.nick && !opts.history) {
			const from = this.fold(msg.nick);
			for (const r of [...(this.requests?.values() || []), this.unlabeledRequest]) {
				if (r?.service && !r.done && this.fold(r.service) === from) return r;
			}
		}
		const u = this.unlabeledRequest;
		if (u && Date.now() < u.until && /^\d{3}$/.test(msg.command) && !opts.history) return u;
		return null;
	}

	finishRequest(req, payload) {
		if (req.done) return;
		req.done = true;
		clearTimeout(req.timer);
		if (req.label) this.requests?.delete(req.label);
		if (this.unlabeledRequest === req) this.unlabeledRequest = null;
		if (req.shown) return;
		const buf = this.buffers.get(req.buf?.key) || this.buffers.get("*server*");
		if (payload?.command === "ACK") this.info(`✓ ${req.what} — done (the server sent no reply)`, "info", buf);
		else if (payload && !payload.type) this.info(`${req.what}: ${replyText(payload, this.nick)}`, "info", buf);
		else if (payload) this.info(`✓ ${req.what} — done`, "info", buf);
		else if (!this.conn?.registered) this.info(`${req.what}: no reply — the connection was lost`, "error", buf);
		// No answer at all: say nothing. Commands passed through to the server (custom modules,
		// services) often don't answer in a way that can be matched to the command, so "No reply"
		// was mostly noise.
	}

	/** Show a reply that the normal handling absorbed without displaying anything. */
	showReply(req, msg) {
		const buf = this.buffers.get(req.buf?.key) || this.buffers.get("*server*");
		const n = parseInt(msg.command, 10);
		this.addMessage(buf, { time: msg.time?.getTime?.() ?? Date.now(), type: n >= 400 && n < 600 ? "error" : "info", text: replyText(msg, this.nick) });
	}

	// ---------------- incoming message dispatch ----------------

	// ---------------- channel list modes (the channel settings window) ----------------

	/** Which list modes can be shown here: bans, ban exceptions and invite exceptions the server says it has. */
	listModes() {
		const a = (this.conn?.isupport.get("CHANMODES") || "b").split(",")[0];
		return ["b", "e", "I"].filter((m) => a.includes(m));
	}

	/** Ask for one list. Resolves { entries: [{ mask, by, at }] } or { error }. */
	channelList(buf, mode) {
		if (!this.conn?.registered || buf.type !== "channel" || !this.listModes().includes(mode)) return Promise.resolve({ error: "Not available" });
		const pending = (this.listPending ||= new Map());
		const key = this.fold(buf.name) + " " + mode;
		if (pending.has(key)) return pending.get(key).promise;
		const p = { entries: [] };
		p.promise = new Promise((resolve) => {
			const timer = setTimeout(() => p.done({ error: "The server didn't answer" }), 10_000);
			p.done = (result) => {
				clearTimeout(timer);
				pending.delete(key);
				resolve(result);
			};
		});
		pending.set(key, p);
		this.conn.raw("MODE", [buf.name, "+" + mode]);
		return p.promise;
	}

	/** True if this line was part of an answer to channelList(), so it isn't also shown. */
	collectList(msg) {
		if (!this.listPending?.size) return false;
		const n = msg.command;
		const chan = this.fold(msg.params[1] || "");
		const entry = { 367: "b", 348: "e", 346: "I" }[n];
		const end = { 368: "b", 349: "e", 347: "I" }[n];
		if (entry || end) {
			const p = this.listPending.get(chan + " " + (entry || end));
			if (!p) return false;
			if (entry) p.entries.push({ mask: msg.params[2], by: msg.params[3] || null, at: Number(msg.params[4]) * 1000 || null });
			else p.done({ entries: p.entries });
			return true;
		}
		if (n !== "482" && n !== "442" && n !== "403") return false; // not an operator, not on it, no such channel
		let ours = false;
		for (const [key, p] of this.listPending) {
			if (!key.startsWith(chan + " ")) continue;
			p.done({ error: msg.params.at(-1) });
			ours = true;
		}
		return ours;
	}

	handle(msg, opts = {}) {
		if (!opts.history && (msg.command === "NOTICE" || /^\d{3}$/.test(msg.command)) && (msg.command !== "NOTICE" || this.fold(msg.params[0] || "") === this.fold(this.nick)) && tellAddons("onLine", { net: this, msg })) return;
		if (this.collectList(msg)) return;
		const req = this.requestFor(msg, opts);
		if (!req) return this.handleInner(msg, opts);
		const before = this.shownCount || 0;
		const replyBuf = this.buffers.get(req.buf?.key);
		this.collected = false;
		this.answered = false;
		this.handleInner(msg, replyBuf ? { ...opts, replyBuf } : opts);
		if (this.answered) {
			this.answered = false;
			req.shown = true;
			return;
		}
		// Gathered into something shown later (the whois card): not a reply of its own.
		if (this.collected) {
			this.collected = false;
			return;
		}
		const numeric = /^\d{3}$/.test(msg.command);
		// A service's notice is the whole answer to a /cs, /ns… command.
		if (req.service && !numeric && this.fold(msg.nick || "") === this.fold(req.service)) {
			req.shown = true;
			this.finishRequest(req, msg);
			return;
		}
		if ((this.shownCount || 0) > before) {
			req.shown = true;
			// The command's own result showed (a JOIN, MODE, NICK…): the background replies after it
			// (names list, topic details) stay as quiet as usual
			if (!numeric) req.eventShown = true;
		} else if ((numeric && !req.eventShown) || msg.command === "PONG") {
			this.showReply(req, msg);
			req.shown = true;
		}
	}

	handleInner(msg, opts = {}) {
		const p = msg.params;
		const time = msg.time.getTime();
		const history = !!opts.history;
		const emit = (buf, m) => {
			const stored = this.addMessage(buf, { time, ...m }, { history, silent: !!opts.collect });
			if (stored && opts.collect) opts.collect.push({ buf, msg: stored });
			return stored;
		};
		if (!history) this.touchUser(msg);

		switch (msg.command) {
			case "PRIVMSG":
			case "NOTICE": {
				if (this.isIgnored(msg)) return;
				let target = p[0];
				let text = p[1] ?? "";
				let statusmsg = null;
				const statusChars = this.conn.isupport.get("STATUSMSG") || "";
				if (statusChars.includes(target[0]) && this.conn.isChannel(target.slice(1))) {
					statusmsg = target[0];
					target = target.slice(1);
				}
				let fromMe = this.isMe(msg.nick);
				// Replayed history: a message from the same nick but a different logged-in account was someone else's
				if (fromMe && history && msg.tags?.account && this.conn.account && String(msg.tags.account).toLowerCase() !== String(this.conn.account).toLowerCase()) fromMe = false;
				const serverNotice = !msg.nick || (!msg.user && !msg.host && msg.nick.includes("."));
				let type = msg.command === "NOTICE" ? "notice" : "message";
				// CTCP
				if (text[0] === "\x01") {
					const body = text.slice(1).replace(/\x01$/, "");
					const sp = body.indexOf(" ");
					const verb = (sp === -1 ? body : body.slice(0, sp)).toUpperCase();
					const arg = sp === -1 ? "" : body.slice(sp + 1);
					if (verb === "ACTION") {
						type = "action";
						text = arg;
					} else if (verb === "ORIVEL" || verb === "LUMEN") { // LUMEN: installations from before the rename
						// Orivel-to-Orivel signal (e.g. "DELETE <msgid>") — handled quietly, never displayed or answered
						const [sub, id] = arg.split(" ");
						if (sub?.toUpperCase() === "DELETE" && id && msg.command === "PRIVMSG") {
							const bufFor = this.conn.isChannel(target) ? this.getBuffer(target) : this.getBuffer(fromMe ? target : msg.nick);
							// Other people's delete signals count only when this network has Orivel signals turned on
							if (bufFor && (fromMe || this.config.orivelSignals === true)) this.applyRemoteDelete(bufFor, id, msg, { history });
						}
						return;
					} else {
						if (msg.command === "PRIVMSG" && !fromMe && !history) this.replyCtcp(msg.nick, verb, arg);
						const route = msg.command === "NOTICE" && !fromMe && !history ? this.ctcpReplyRoute(msg.nick, verb, arg) : null;
						const took = route?.ms != null ? ` (${(route.ms / 1000).toFixed(2)} s)` : "";
						emit(route?.buf || this.buffers.get("*server*"), {
							type: "ctcp",
							nick: msg.nick,
							text: `${msg.command === "NOTICE" ? "CTCP reply" : "CTCP"} ${verb}${arg ? " " + arg : ""}${took}`,
						});
						return;
					}
				}
				if (!fromMe) {
					const where = serverNotice || target === "*" || (!this.conn.registered && !this.conn.isChannel(target)) ? "*server*" : this.conn.isChannel(target) ? target : msg.nick;
					if (this.isHiddenText(text, msg, where)) return;
				}
				let buf;
				if (serverNotice || target === "*" || (!this.conn.registered && !this.conn.isChannel(target))) buf = this.buffers.get("*server*");
				else if (this.conn.isChannel(target)) buf = this.ensureBuffer(target, "channel");
				else if (fromMe) buf = this.ensureBuffer(target, "query");
				else if (type === "notice" && !this.getBuffer(msg.nick) && (buf = this.serviceReplyBuffer(msg.nick))) {
					// answering a /ns, /cs… typed in another window: shown there
				} else if (type === "notice" && !this.getBuffer(msg.nick) && this.session.settings.noticesToServer !== false) buf = this.buffers.get("*server*");
				else buf = this.openedByThem(msg.nick);
				if (type === "notice" && !fromMe && !history && !serverNotice && !this.conn.isChannel(target) && buf && privateNotice({ net: this, buffer: buf, nick: msg.nick, user: msg.user, host: msg.host, text, time: msg.tags.time ? Date.parse(msg.tags.time) : Date.now() })) return;

				let tempId;
				if (fromMe && msg.tags.label && this.labelToTemp.has(msg.tags.label)) {
					tempId = this.labelToTemp.get(msg.tags.label);
					this.labelToTemp.delete(msg.tags.label);
				} else if (fromMe && opts.label && this.labelToTemp.has(opts.label)) {
					tempId = this.labelToTemp.get(opts.label);
					this.labelToTemp.delete(opts.label);
				}
				const u = this.getUser(msg.nick || "", false);
				emit(buf, {
					id: msg.tags.msgid,
					type,
					nick: msg.nick || msg.prefix,
					user: msg.user,
					host: msg.host,
					account: msg.tags.account,
					text,
					self: fromMe,
					// Server window and notices in a DM: only your own highlight rules count (your nick is in
					// half of all server notices). A DM message itself always notifies anyway.
					highlight:
						!fromMe &&
						(buf.type === "server"
							? this.isHighlight(text, msg.nick, buf, msg, { rulesOnly: true })
							: buf.type === "query"
								? type !== "notice" || this.isHighlight(text, msg.nick, buf, msg, { rulesOnly: true })
								: this.isHighlight(text, msg.nick, buf, msg)),
					replyTo: msg.tags["+draft/reply"] || msg.tags["+reply"],
					bot: "bot" in msg.tags || "draft/bot" in msg.tags || u?.bot,
					tempId,
					statusmsg,
				});
				if (!history) this.clearTyping(buf, msg.nick);
				if (!history && buf.type === "channel")
					channelMessage({ net: this, buffer: buf, nick: msg.nick, user: msg.user, host: msg.host, type, text });
				return;
			}
			case "TAGMSG": {
				if (this.isIgnored(msg)) return;
				const target = p[0];
				const buf = this.conn.isChannel(target) ? this.getBuffer(target) : this.isMe(target) ? this.getBuffer(msg.nick) : this.getBuffer(target);
				const typing = msg.tags["+typing"] ?? msg.tags["+draft/typing"];
				if (typing && buf && !history && !this.isMe(msg.nick)) {
					this.session.broadcast({ t: "typing", netId: this.id, bufId: buf.id, nick: msg.nick, state: typing });
				}
				const orivelDelete = msg.tags["+orivel/delete"] || msg.tags["+lumen/delete"]; // +lumen/: before the rename
				if (orivelDelete && this.isMe(msg.nick) && this.conn.orivelTagProbe?.msgid === orivelDelete) {
					// Our tag survived the trip: the server passes it through, keep using it
					clearTimeout(this.conn.orivelTagProbe.timer);
					this.conn.orivelTagProbe = null;
					this.conn.orivelTagOk = true;
				}
				if (orivelDelete) {
					const t = msg.params[0];
					const b = this.conn.isChannel(t) ? this.getBuffer(t) : this.getBuffer(this.isMe(msg.nick) ? t : msg.nick);
					if (b && (this.isMe(msg.nick) || this.config.orivelSignals === true)) this.applyRemoteDelete(b, orivelDelete, msg, { history });
				}
				const react = msg.tags["+draft/react"] ?? msg.tags["+react"];
				const unreact = msg.tags["+draft/unreact"];
				const replyTo = msg.tags["+draft/reply"] ?? msg.tags["+reply"];
				if ((react || unreact) && replyTo) this.applyReaction(replyTo, msg.nick, react || unreact, !!unreact && !react);
				return;
			}
			case "REDACT": {
				// REDACT <target> <msgid> [:reason]
				const [rtarget, msgid, reason] = p;
				const rbuf = this.conn.isChannel(rtarget) ? this.getBuffer(rtarget) : this.getBuffer(this.isMe(rtarget) ? msg.nick : rtarget);
				if (rbuf) this.applyRedact(msgid, msg.nick, reason, rbuf.key); // a redaction only reaches messages in the window it names
				return;
			}
			case "MARKREAD": {
				// MARKREAD <target> timestamp=... | *
				const buf = this.getBuffer(p[0]);
				const ts = (p[1] || "").startsWith("timestamp=") ? Date.parse(p[1].slice(10)) : null;
				if (buf && ts && ts > buf.lastRead) this.setRead(buf, ts, { fromServer: true });
				return;
			}
			case "JOIN": {
				const chan = p[0];
				const buf = this.ensureBuffer(chan, "channel");
				const u = this.getUser(msg.nick, true);
				if (this.conn.has("extended-join") && p.length >= 3) {
					u.account = p[1] === "*" ? null : p[1];
					u.realname = p[2];
				}
				if (!history) buf.members.set(this.fold(msg.nick), buf.members.get(this.fold(msg.nick)) || "");
				if (this.isMe(msg.nick) && !history) {
					buf.joined = true;
					buf.members.clear();
					buf.members.set(this.fold(msg.nick), "");
					if (!this.config.autojoin.some((c) => this.fold(c) === buf.key)) {
						this.config.autojoin.push(chan);
						this.config.parted = this.config.parted.filter((c) => this.fold(c) !== buf.key);
						this.session.save();
						this.pushNetwork(); // keep the browser's copy of the lists current (network settings form)
					}
					this.pushBuffer(buf);
					if (this.conn.hasAny("no-implicit-names", "draft/no-implicit-names")) this.conn.raw("NAMES", [chan]);
				} else if (!history) {
					this.pushUser(u);
					this.session.broadcast({ t: "member", netId: this.id, bufId: buf.id, nick: msg.nick, modes: "", user: this.userView(u) });
				}
				emit(buf, { type: "join", nick: msg.nick, user: msg.user, host: msg.host, account: u.account, self: this.isMe(msg.nick) });
				return;
			}
			case "PART": {
				const buf = this.getBuffer(p[0]);
				if (!buf) return;
				emit(buf, { type: "part", nick: msg.nick, user: msg.user, host: msg.host, text: p[1] || "", self: this.isMe(msg.nick) });
				if (history) return;
				if (this.isMe(msg.nick)) {
					buf.joined = false;
					buf.members.clear();
					// Keep the buffer (and its history) but don't rejoin on reconnect.
					this.config.autojoin = this.config.autojoin.filter((c) => this.fold(c) !== buf.key);
					if (!this.config.parted.some((c) => this.fold(c) === buf.key)) this.config.parted.push(buf.name);
					this.session.save();
					this.pushBuffer(buf);
					this.pushNetwork(); // the browser's copy of the lists (network settings form) changes too
				} else {
					buf.members.delete(this.fold(msg.nick));
					this.session.broadcast({ t: "member-remove", netId: this.id, bufId: buf.id, nick: msg.nick });
					this.gcUser(msg.nick);
				}
				return;
			}
			case "KICK": {
				const buf = this.getBuffer(p[0]);
				if (!buf) return;
				emit(buf, { type: "kick", nick: msg.nick, text: p[2] || "", extra: { target: p[1] }, self: this.isMe(p[1]), highlight: this.isMe(p[1]) });
				if (history) return;
				if (this.isMe(p[1])) {
					buf.joined = false;
					buf.members.clear();
					this.pushBuffer(buf);
					this.rejoinLater(buf);
				} else {
					buf.members.delete(this.fold(p[1]));
					this.session.broadcast({ t: "member-remove", netId: this.id, bufId: buf.id, nick: p[1] });
				}
				return;
			}
			case "QUIT": {
				if (!history && !this.isMe(msg.nick) && this.isWanted(msg.nick)) this.tryReclaim();
				const key = this.fold(msg.nick);
				for (const buf of this.buffers.values()) {
					if (buf.members.has(key) || (buf.type === "query" && buf.key === key)) {
						emit(buf, { type: "quit", nick: msg.nick, user: msg.user, host: msg.host, text: p[0] || "" });
						if (!history && buf.members.delete(key)) this.session.broadcast({ t: "member-remove", netId: this.id, bufId: buf.id, nick: msg.nick });
					}
				}
				if (!history) this.gcUser(msg.nick);
				return;
			}
			case "NICK": {
				const oldKey = this.fold(msg.nick);
				const newNick = p[0];
				const newKey = this.fold(newNick);
				if (history) return;
				const u = this.users.get(oldKey);
				if (u) {
					this.users.delete(oldKey);
					u.nick = newNick;
					// They just changed nick, so they're online. The record carries the old nick's state, which
					// may be MONITOR's "offline" for it, and replaces whatever MONITOR just said for the new one.
					if (u.online === false) u.online = true;
					this.users.set(newKey, u);
				}
				for (const buf of this.buffers.values()) {
					if (buf.members.has(oldKey)) {
						const modes = buf.members.get(oldKey);
						buf.members.delete(oldKey);
						buf.members.set(newKey, modes);
						emit(buf, { type: "nick", nick: msg.nick, text: newNick, self: this.isMe(newNick) });
					}
				}
				// Rename the query buffer if any
				// Only seen when we share a channel: UnrealIRCd sends NICK to common channels, and MONITOR
				// says just "old nick offline" / "new nick online" (src/modules/monitor.c, nick.c).
				this.followQueryNick(msg.nick, newNick, emit);
				if (this.isMe(newNick) && this.isWanted(newNick)) this.reclaimed(newNick);
				else if (!this.isMe(newNick) && this.isWanted(msg.nick)) this.tryReclaim();
				if (this.isMe(newNick)) {
					// A /nick you typed becomes the network's nick, so a reconnect keeps it. Not a rename
					// by services, by the server, or back from "nick_".
					const chosen = this.chosenNick;
					this.chosenNick = null;
					if (chosen && Date.now() - chosen.at < 60_000 && this.fold(chosen.nick) === this.fold(newNick) && this.config.nick !== newNick) {
						this.config.nick = newNick;
						this.session.save();
					}
					this.emitServerNickChange(msg.nick, newNick);
					this.pushNetwork();
				}
				this.session.broadcast({ t: "nick", netId: this.id, from: msg.nick, to: newNick, user: u ? this.userView(u) : null });
				return;
			}
			case "TOPIC": {
				const buf = this.getBuffer(p[0]);
				if (!buf) return;
				emit(buf, { type: "topic", nick: msg.nick, text: p[1] || "" });
				if (!history) {
					buf.topic = p[1] || "";
					buf.topicBy = msg.nick;
					this.pushBuffer(buf);
				}
				return;
			}
			case "MODE":
				if (!history) this.handleMode(msg, emit);
				return;
			case "INVITE": {
				const text = this.isMe(p[0]) ? `invited you to ${p[1]}` : `invited ${p[0]} to ${p[1]}`;
				const buf = this.getBuffer(p[1]) || this.buffers.get("*server*");
				emit(buf, { type: "invite", nick: msg.nick, text, extra: { channel: p[1], target: p[0] }, highlight: this.isMe(p[0]) });
				return;
			}
			case "AWAY": {
				const u = this.getUser(msg.nick, true);
				u.away = p[0] || null;
				this.pushUser(u);
				return;
			}
			case "ACCOUNT": {
				const u = this.getUser(msg.nick, true);
				u.account = p[0] === "*" ? null : p[0];
				this.pushUser(u);
				return;
			}
			case "CHGHOST": {
				const u = this.getUser(msg.nick, true);
				u.user = p[0];
				u.host = p[1];
				this.pushUser(u);
				return;
			}
			case "SETNAME": {
				const u = this.getUser(msg.nick, true);
				u.realname = p[0];
				this.pushUser(u);
				return;
			}
			case "RENAME": {
				// draft/channel-rename: RENAME <old> <new> :<reason>
				const buf = this.getBuffer(p[0]);
				if (!buf) return;
				emit(buf, { type: "rename", nick: msg.nick, text: p[2] || "", extra: { from: p[0], to: p[1] } });
				this.renameBuffer(buf, p[1]);
				return;
			}
			case "METADATA":
				// METADATA <Target> <Key> <Visibility> [:<Value>]
				this.applyMetadata(p[0], p[1], p.length >= 4 ? p[3] : null);
				return;
			case "FAIL":
			case "WARN":
			case "NOTE": {
				// Standard replies: <command> <code> [<context>...] :<description>
				const [command, code, ...rest] = p;
				const description = rest.pop();
				if (command === "METADATA" && code === "KEY_NO_PERMISSION") return;
				emit(this.currentOrServer(), {
					type: msg.command === "FAIL" ? "error" : "info",
					text: `${msg.command} ${command} ${code}${rest.length ? " (" + rest.join(" ") + ")" : ""}: ${description}`,
				});
				return;
			}
			case "REGISTER":
			case "VERIFY": {
				emit(this.buffers.get("*server*"), { type: "info", text: `${msg.command} ${p.slice(0, 2).join(" ")}: ${p[p.length - 1]}` });
				return;
			}
		}
		if (/^\d{3}$/.test(msg.command)) this.handleNumeric(msg, emit, opts);
	}

	currentOrServer() {
		return this.buffers.get("*server*");
	}

	emitServerNickChange(from, to) {
		this.info(`You are now known as ${to}`);
	}

	/**
	 * The person in the DM with oldNick is now newNick: the window follows them (or, if a window for the new nick
	 * is already open, both say so). Also used by installation add-ons that learn of a nick change some other way.
	 */
	followQueryNick(oldNick, newNick, emit = (buf, m) => this.addMessage(buf, { time: Date.now(), ...m })) {
		const oldKey = this.fold(oldNick);
		const newKey = this.fold(newNick);
		const q = this.buffers.get(oldKey);
		if (!q || q.type !== "query" || oldKey === newKey) return false;
		emit(q, { type: "nick", nick: oldNick, text: newNick });
		if (!this.buffers.has(newKey)) {
			this.renameBuffer(q, newNick);
			// Watch the new nick for the window's presence; the old one only if it's on the notify list
			if (this.conn?.registered && this.conn.isupport.has("MONITOR")) {
				this.conn.raw("MONITOR", ["+", newNick]);
				if (!this.isOnNotify(oldNick)) this.conn.raw("MONITOR", ["-", oldNick]);
			}
		} else emit(this.buffers.get(newKey), { type: "nick", nick: oldNick, text: newNick }); // both windows say so
		return true;
	}

	renameBuffer(buf, newName) {
		const newKey = this.bufferKey(newName);
		const oldId = buf.id;
		this.buffers.delete(buf.key);
		this.store.renameBuffer(this.uid, this.id, buf.key, newKey);
		if (this.config.logFolder) this.session.server.textlog?.renameConversation(this.uid, this.config.logFolder, buf.key, newKey);
		if (this.config.buffers[buf.key]) {
			this.config.buffers[newKey] = this.config.buffers[buf.key];
			delete this.config.buffers[buf.key];
		}
		this.moveClearedMark(buf.key, newKey);
		const list = buf.type === "channel" ? this.config.autojoin : this.config.queries;
		const i = list.findIndex((n) => this.fold(n) === buf.key);
		if (i !== -1) list[i] = newName;
		const o = this.config.bufferOrder.indexOf(buf.key);
		if (o !== -1) this.config.bufferOrder[o] = newKey; // keeps its place in the sidebar
		buf.key = newKey;
		buf.name = newName;
		buf.id = `${this.id}/${newKey}`;
		this.buffers.set(newKey, buf);
		this.session.save();
		this.session.broadcast({ t: "buffer-rename", netId: this.id, oldId, buffer: this.bufferView(buf) });
	}

	/** The CTCP VERSION answer: config "ctcpVersion" (guests: "guest.ctcpVersion" first), "{version}" is
	 *  Orivel's version. "" or false: no answer. */
	ctcpVersion() {
		const c = this.session.server?.config || {};
		const pick = this.session.guest && c.guest && "ctcpVersion" in c.guest ? c.guest.ctcpVersion : c.ctcpVersion;
		if (pick === false || pick === "") return null;
		const text = typeof pick === "string" ? pick : c.name ? this.session.server.appName() : "Orivel IRC";
		return text.replace(/\{version\}/g, this.session.server?.version || "").replace(/[\x00-\x1f]/g, "").slice(0, 300) || null;
	}

	replyCtcp(nick, verb, arg) {
		if (!["VERSION", "PING", "TIME", "CLIENTINFO"].includes(verb)) return;
		// Flood protection (as mIRC has): a burst of CTCPs from many people would otherwise make us send as many
		// replies, and the IRC server disconnects a client that sends too fast. 4 replies per 10 s, the rest ignored.
		const now = Date.now();
		this.ctcpReplies = (this.ctcpReplies || []).filter((t) => now - t < 10_000);
		if (this.ctcpReplies.length >= 4) return;
		this.ctcpReplies.push(now);
		const reply = (body) => this.conn.raw("NOTICE", [nick, `\x01${verb} ${body}\x01`]);
		const version = this.ctcpVersion();
		if (verb === "VERSION") version && reply(version);
		else if (verb === "PING") reply(String(arg || "").slice(0, 64));
		// UTC: the server's own clock and time zone say nothing about the person, and shouldn't be given away.
		// Only an IRC operator who asks gets this window's local time (server/oper-time.js).
		else if (verb === "TIME") operTimeText({ net: this, nick }).then((t) => reply(t || new Date().toUTCString()), () => reply(new Date().toUTCString()));
		// ORIVEL only when this network sends Orivel's over-IRC delete signals (off by default)
		else if (verb === "CLIENTINFO") reply(`ACTION CLIENTINFO${this.config.orivelSignals === true ? " ORIVEL" : ""} PING TIME${version ? " VERSION" : ""}`);
	}

	clearTyping(buf, nick) {
		this.session.broadcast({ t: "typing", netId: this.id, bufId: buf.id, nick, state: "done" });
	}

	/** IRCv3 message-redaction: someone deleted a message for everyone. */
	applyRedact(msgid, by, reason, bufKey = null) {
		if (bufKey) {
			const found = this.store.get(this.uid, this.id, String(msgid));
			if (found && found.buf !== bufKey) return;
		}
		const res = this.store.mutate(this.uid, this.id, msgid, (m) => {
			m.redacted = { by, reason: reason || null };
			m.text = "";
		});
		if (res?.locked) return this.store.queueOp(this.uid, this.id, { k: "redact", msgid, by, reason: reason || null, buf: bufKey });
		if (res) {
			const buf = this.buffers.get(res.buf);
			if (buf) this.session.broadcast({ t: "msg-update", netId: this.id, bufId: buf.id, msg: res.msg });
		}
	}

	/** A change to a message that arrived while the history key was locked (store.queueOp), now unlocked. */
	replayHistoryOp(op) {
		try {
			if (op.k === "redact") this.applyRedact(op.msgid, op.by, op.reason, op.buf || null);
			else if (op.k === "react") this.applyReaction(op.msgid, op.nick, op.emoji, op.remove);
			else if (op.k === "peerDelete") this.applyPeerDelete(op.msgid, op.by);
			else if (op.k === "peerEdit") this.applyPeerEdit(op.msgid, op.by, op.text);
			else if (op.k === "remoteDelete") {
				const buf = this.buffers.get(op.buf);
				if (buf) this.remoteDeleteDecided(buf, op.msgid, op.d);
			}
		} catch (e) {
			console.error(`[history] replaying a queued change failed: ${e.message}`);
		}
	}

	applyReaction(msgid, nick, emoji, remove) {
		const res = this.store.mutate(this.uid, this.id, msgid, (m) => {
			m.reactions = m.reactions || {};
			const list = new Set(m.reactions[emoji] || []);
			if (remove) list.delete(nick);
			else list.add(nick);
			if (list.size) m.reactions[emoji] = [...list];
			else delete m.reactions[emoji];
		});
		if (res?.locked) return this.store.queueOp(this.uid, this.id, { k: "react", msgid, nick, emoji, remove: !!remove });
		if (res) {
			const buf = this.buffers.get(res.buf);
			if (buf) this.session.broadcast({ t: "msg-update", netId: this.id, bufId: buf.id, msg: res.msg });
		}
	}

	applyMetadata(target, key, value) {
		if (!target || !key) return;
		const isChan = this.conn.isChannel(target);
		if (isChan) {
			const buf = this.getBuffer(target);
			if (!buf) return;
			if (value === null) delete buf.meta[key];
			else buf.meta[key] = value;
			this.pushBuffer(buf);
			return;
		}
		const nick = target === "*" ? this.nick : target;
		const u = this.getUser(nick, true);
		if (value === null) delete u.meta[key];
		else u.meta[key] = value;
		if (this.isMe(nick)) {
			if (value === null) delete this.config.metadata[key];
			else this.config.metadata[key] = value;
			this.session.save();
			this.pushNetwork();
			this.session.server?.peerMetadataChanged?.(this);
		}
		this.pushUser(u);
	}

	setRead(buf, time, { fromServer = false, by = null } = {}) {
		if (time <= buf.lastRead) {
			// Already read up to here — but if the counts still say otherwise, correct them
			if (buf.unread || buf.highlights) {
				const counts = this.store.unreadSince(this.uid, this.id, buf.key, buf.lastRead);
				buf.unread = counts.unread;
				buf.highlights = counts.highlights;
				this.pushBuffer(buf);
				this.session.pushRead?.(buf, fromServer ? "IRC read marker" : by);
			}
			return;
		}
		buf.lastRead = time;
		const counts = this.store.unreadSince(this.uid, this.id, buf.key, time);
		buf.unread = counts.unread;
		buf.highlights = counts.highlights;
		this.config.buffers[buf.key] = { ...(this.config.buffers[buf.key] || {}), lastRead: time };
		this.session.saveSoon();
		this.pushBuffer(buf);
		this.session.pushRead?.(buf, fromServer ? "IRC read marker" : by);
		if (!fromServer && this.conn?.registered && this.conn.has("draft/read-marker") && buf.type !== "server") {
			// The timestamp MUST be a real message's time tag (ircv3.net/specs/extensions/read-marker), not "now":
			// the newest stored message at or before the read time (its time came from the server's time tag).
			const last = this.store.before(this.uid, this.id, buf.key, time + 1, 1)[0];
			if (last?.time) this.conn.raw("MARKREAD", [buf.name, "timestamp=" + new Date(last.time).toISOString()]);
		}
	}

	setBufferFlag(buf, flag, value) {
		buf[flag] = !!value;
		this.config.buffers[buf.key] = { ...(this.config.buffers[buf.key] || {}), [flag]: !!value };
		this.session.save();
		this.pushBuffer(buf);
	}

	// ---------------- MODE ----------------

	/** Track our own user modes; +o / +O means we're an IRC operator. */
	applyUserModes(modestr) {
		let modes = new Set(this.userModes || "");
		let adding = true;
		for (const ch of modestr) {
			if (ch === "+") adding = true;
			else if (ch === "-") adding = false;
			else if (adding) modes.add(ch);
			else modes.delete(ch);
		}
		this.userModes = [...modes].sort().join("");
		const wasOper = !!this.oper;
		this.oper = modes.has("o") || modes.has("O");
		if (wasOper !== this.oper) this.info(this.oper ? "You are now an IRC operator" : "You are no longer an IRC operator");
		this.pushNetwork();
	}

	handleMode(msg, emit) {
		const [target, modestr = "", ...args] = msg.params;
		if (!this.conn.isChannel(target)) {
			if (this.isMe(target)) this.applyUserModes(modestr);
			emit(this.buffers.get("*server*"), { type: "mode", nick: msg.nick, text: [modestr, ...args].join(" ") });
			return;
		}
		const buf = this.getBuffer(target);
		if (!buf) return;
		const prefixes = this.conn.prefixModes;
		const chanmodes = (this.conn.isupport.get("CHANMODES") || "beI,k,l,imnpst").split(",");
		let adding = true;
		let ai = 0;
		let membersChanged = false;
		for (const ch of modestr) {
			if (ch === "+") adding = true;
			else if (ch === "-") adding = false;
			else {
				const prefix = prefixes.find((x) => x.mode === ch);
				const takesArg =
					!!prefix || chanmodes[0]?.includes(ch) || chanmodes[1]?.includes(ch) || (adding && chanmodes[2]?.includes(ch));
				const arg = takesArg ? args[ai++] : undefined;
				if (prefix && arg) {
					const key = this.fold(arg);
					if (buf.members.has(key)) {
						let modes = buf.members.get(key).replace(ch, "");
						if (adding) modes += ch;
						// keep modes ordered by rank
						modes = prefixes.map((x) => x.mode).filter((m) => modes.includes(m)).join("");
						buf.members.set(key, modes);
						membersChanged = true;
					}
				}
			}
		}
		emit(buf, { type: "mode", nick: msg.nick, text: [modestr, ...args].join(" ") });
		if (membersChanged) this.pushMembers(buf);
		this.conn.raw("MODE", [target]); // refresh channel modes (cheap)
	}

	// ---------------- numerics ----------------

	handleNumeric(msg, emit, opts) {
		const p = msg.params;
		const n = msg.command;
		const server = this.buffers.get("*server*");
		const rest = p.slice(1);
		if (n === "422") {
			this.welcomeOver = true; // no MOTD: the welcome burst is over
			if (this.guestRestorePending) this.restoreGuestProfile({ force: true });
		}
		switch (n) {
			case "001":
			case "002":
			case "003":
			case "004":
			case "005":
				if (n === "005") return;
				if (n === "004") {
					this.ircdVersion = p[2] || null;
					this.pushNetwork();
				}
				emit(server, { type: "info", text: n === "004" ? rest.join(" ") : rest[rest.length - 1] });
				return;
			case "375":
			case "372":
			case "376":
				if (n === "376") {
					this.welcomeOver = true;
					if (this.guestRestorePending) this.restoreGuestProfile({ force: true });
				}
				emit(server, { type: "motd", text: rest[rest.length - 1].replace(/^- ?/, "") });
				return;
			case "221": // RPL_UMODEIS
				this.userModes = "";
				this.applyUserModes(p[1] || "");
				return;
			case "381": // RPL_YOUREOPER
				this.oper = true;
				this.pushNetwork();
				emit(server, { type: "info", text: p[p.length - 1] });
				this.conn.raw("MODE", [this.nick]);
				return;
			case "324": {
				// RPL_CHANNELMODEIS
				const buf = this.getBuffer(p[1]);
				if (buf) {
					buf.modes = p.slice(2).join(" ");
					this.pushBuffer(buf);
				}
				return;
			}
			case "329":
				return;
			case "331":
			case "332": {
				const buf = this.getBuffer(p[1]);
				if (buf) {
					buf.topic = n === "332" ? p[2] : "";
					this.pushBuffer(buf);
				}
				return;
			}
			case "333": {
				const buf = this.getBuffer(p[1]);
				if (buf) {
					buf.topicBy = (p[2] || "").split("!")[0];
					buf.topicTime = parseInt(p[3], 10) * 1000;
					this.pushBuffer(buf);
				}
				return;
			}
			case "353": {
				// RPL_NAMREPLY <me> <sym> <chan> :names
				const buf = this.getBuffer(p[2]);
				if (!buf) return;
				if (!buf.namesInProgress) {
					buf.namesInProgress = true;
					buf.members.clear();
				}
				for (const tok of (p[3] || "").split(" ")) {
					if (!tok) continue;
					let i = 0;
					let modes = "";
					// multi-prefix: "~@nick". Symbols from PREFIX, plus the usual ones in case PREFIX
					// hasn't been seen (yet) — a nick can never start with these characters.
					for (let m; i < tok.length && (m = this.prefixModeFor(tok[i])); i++) if (!modes.includes(m)) modes += m;
					modes = this.rankModes(modes);
					const mask = tok.slice(i);
					const bang = mask.indexOf("!");
					const at = mask.indexOf("@");
					const nick = bang !== -1 ? mask.slice(0, bang) : at !== -1 ? mask.slice(0, at) : mask;
					const u = this.getUser(nick, true);
					if (bang !== -1) u.user = mask.slice(bang + 1, at !== -1 ? at : undefined);
					if (at !== -1) u.host = mask.slice(at + 1);
					buf.members.set(this.fold(nick), modes);
				}
				return;
			}
			case "366": {
				const buf = this.getBuffer(p[1]);
				if (!buf) return;
				buf.namesInProgress = false;
				this.pushBuffer(buf);
				this.pushMembers(buf);
				// WHOX for accounts / away / realnames on reasonably sized channels
				if (buf.members.size <= 500) {
					if (this.conn.isupport.has("WHOX")) this.conn.raw("WHO", [buf.name, "%tcuhnfar,042"]);
					else this.conn.raw("WHO", [buf.name]);
				}
				this.conn.raw("MODE", [buf.name]);
				this.fetchLatestHistory(buf);
				return;
			}
			case "352": {
				// RPL_WHOREPLY <me> <chan> <user> <host> <server> <nick> <flags> :<hop> <realname>
				const u = this.getUser(p[5], true);
				u.user = p[2];
				u.host = p[3];
				u.away = p[6]?.includes("G") ? u.away || "Away" : null;
				u.oper = !!p[6]?.includes("*");
				if (this.conn.isupport.get("BOT") && p[6]?.includes(this.conn.isupport.get("BOT"))) u.bot = true;
				u.realname = (p[7] || "").replace(/^\d+ /, "");
				this.whoDirty = true;
				return;
			}
			case "354": {
				// WHOX: <me> 042 <chan> <user> <host> <nick> <flags> <account> :<realname>
				if (p[1] !== "042") return;
				const u = this.getUser(p[5], true);
				u.user = p[3];
				u.host = p[4];
				u.away = p[6]?.includes("G") ? u.away || "Away" : null;
				u.oper = !!p[6]?.includes("*");
				if (this.conn.isupport.get("BOT") && p[6]?.includes(this.conn.isupport.get("BOT"))) u.bot = true;
				u.account = p[7] === "0" ? null : p[7];
				u.realname = p[8] || "";
				this.whoDirty = true;
				return;
			}
			case "315": {
				// end of WHO: refresh members with richer data
				const buf = this.getBuffer(p[1]);
				if (buf && this.whoDirty) this.pushMembers(buf);
				this.whoDirty = false;
				return;
			}
			case "301": {
				// RPL_AWAY (in whois or on PRIVMSG)
				const u = this.getUser(p[1], true);
				u.away = p[2] || "Away";
				const w = this.whoisPending.get(this.fold(p[1]));
				// No "<nick> is away: …" line in the chat: away shows on the avatar,
				// the member list, the DM's header and in WHOIS instead.
				if (w) {
					w.away = p[2];
					this.collected = true;
				}
				return;
			}
			case "305":
			case "306":
				// RPL_UNAWAY / RPL_NOWAWAY: no "You have been marked as being away" lines either.
				return;
			case "314":
				// RPL_WHOWASUSER <me> <nick> <user> <host> * :<realname>: one record starts (there can be several)
				this.whowasStart(p);
				return;
			case "406": {
				// ERR_WASNOSUCHNICK: where you asked, not the server window
				const from = this.whowasFrom?.get(this.fold(p[1] || ""));
				emit(from && this.buffers.get(from.key) === from ? from : server, { type: "error", text: `No record of ${p[1]}: the server doesn't remember anyone recently using that nick` });
				return;
			}
			case "369": {
				// RPL_ENDOFWHOWAS: show each record as a card, like WHOIS
				this.whowasEnd(p[1], emit, server);
				return;
			}
			case "311":
			case "312":
			case "313":
			case "317":
			case "319":
			case "330":
			case "338":
			case "378":
			case "379":
			case "671":
			case "276":
			case "320":
			case "335":
			case "760":
			case "307":
			case "310":
			case "344":
			case "569":
				if (this.whowasLine(msg)) return;
				this.collectWhois(msg);
				return;
			case "318": {
				const key = this.fold(p[1]);
				const w = this.whoisPending.get(key);
				this.whoisPending.delete(key);
				const open = this.whoisOpen?.get(key);
				this.whoisOpen?.delete(key);
				const from = this.whoisFrom?.get(key);
				this.whoisFrom?.delete(key);
				if (w) {
					if (open && !this.guestNewBufferError?.(w.nick)) {
						const b = this.ensureBuffer(w.nick, "query");
						this.pushBuffer(b);
						this.session.focus?.(b, open.ws);
					}
					this.session.broadcast({ t: "whois", netId: this.id, whois: w });
					if (this.silentWhois.delete(key)) return;
					// The browser shows w as a card; this text is for logs, search and notifications
					const parts = [`${w.nick} (${w.user}@${w.host})`];
					if (w.realname) parts.push(`"${w.realname}"`);
					if (w.account) parts.push(`logged in as ${w.account}`);
					if (w.channels) parts.push(`on ${w.channels}`);
					if (w.server) parts.push(`via ${w.server}`);
					if (w.idle != null) parts.push(`idle ${formatDuration(w.idle)}`);
					if (w.secure) parts.push("using a secure connection");
					const asked = from && this.buffers.get(from.key) === from ? from : null; // still open?
					emit(this.buffers.get(key) || asked || server, { type: "whois", text: parts.join(" · "), extra: w });
				}
				return;
			}
			case "321":
				this.chanlist = [];
				return;
			case "322":
				if (!this.chanlist) this.chanlist = [];
				if (this.chanlist.length < 10000) this.chanlist.push({ name: p[1], users: parseInt(p[2], 10) || 0, topic: p[3] || "" });
				return;
			case "323":
				this.session.broadcast({ t: "chanlist", netId: this.id, list: (this.chanlist || []).sort((a, b) => b.users - a.users) });
				this.chanlist = null;
				return;
			case "730":
			case "731": {
				// MONITOR online/offline: :server 730 me :nick!user@host,nick2...
				for (const target of (p[1] || "").split(",")) {
					if (!target) continue;
					const nick = target.split("!")[0];
					const u = this.getUser(nick, true);
					u.online = n === "730";
					this.pushUser(u);
					this.notifyPresence(nick, u.online);
					if (!u.online && this.isWanted(nick)) this.tryReclaim();
				}
				return;
			}
			case "732":
			case "733":
			case "734":
				return;
			case "761": {
				// RPL_KEYVALUE <me> <Target> <Key> <Visibility> :<Value>
				this.applyMetadata(p[1], p[2], p[4] ?? "");
				return;
			}
			case "766": // RPL_KEYNOTSET
				this.applyMetadata(p[1], p[2], null);
				return;
			case "770":
			case "771":
			case "772":
				return;
			case "774": {
				// RPL_METADATASYNCLATER <me> <Target> [<RetryAfter>]
				const target = p[1];
				const retry = Math.max(1, parseInt(p[2], 10) || 5);
				setTimeout(() => this.conn?.registered && this.conn.raw("METADATA", [target, "SYNC"]), retry * 1000);
				return;
			}
			case "762": // legacy end of metadata
			case "900":
			case "903":
				emit(server, { type: "info", text: rest[rest.length - 1] });
				return;
			case "432":
			case "437":
			case "433":
				// Our own attempt to take the nick back failing is expected: say nothing, wait for the next chance.
				if (this.isWanted(p[1]) && Date.now() - this.reclaimAsked < 10_000) {
					if (n === "432") this.endReclaim(); // the server won't ever give us this one
					return;
				}
				if (n !== "433") {
					emit(this.currentOrServer(), { type: "error", text: [p[1], p[p.length - 1]].join(": ") });
					return;
				}
				emit(this.currentOrServer(), { type: "error", text: `Nickname ${p[1]} is already in use` });
				return;
			case "402": {
				// "WHOIS nick nick" asks the server they're on: for someone who has gone, that's ERR_NOSUCHSERVER
				// naming the nick. Say what it means, where you asked.
				const key = this.fold(p[1] || "");
				const open = this.whoisOpen?.get(key);
				const from = this.whoisFrom?.get(key);
				if (open || from || this.whoisPending.has(key)) {
					this.whoisOpen?.delete(key);
					this.whoisFrom?.delete(key);
					this.whoisPending.delete(key);
					if (this.silentWhois.delete(key)) return;
					const where = this.getBuffer(p[1]) || (from && this.buffers.get(from.key) === from ? from : open?.from && this.buffers.get(open.from.key) === open.from ? open.from : server);
					// They've gone: ask WHOWAS for the last record straight away (RFC 2812 3.6.3, WHOWAS <nick> <count>;
					// UnrealIRCd answers 314… 369, or 406 then 369). Its card, or "No record", appears where you asked.
					if (where !== server) (this.whowasFrom ||= new Map()).set(key, where);
					else this.whowasFrom?.delete(key);
					this.conn.raw("WHOWAS", [p[1], "1"]);
					this.answered = true; // the WHOWAS card answers it: no generic reply line for this labeled response
					return;
				}
				emit(opts.replyBuf || server, { type: "error", text: `${p[1]}: ${p[p.length - 1]}` });
				return;
			}
			case "401": {
				// ERR_NOSUCHNICK: show it in their conversation window if one is open
				const qb = p[1] && !this.conn.isChannel(p[1]) ? this.getBuffer(p[1]) : null;
				const open = p[1] && this.whoisOpen?.get(this.fold(p[1]));
				if (open) {
					// /whois for someone who isn't online: show who last used the nick instead (as for 402 below)
					const key = this.fold(p[1]);
					this.whoisOpen.delete(key);
					const where = qb || (open.from && this.buffers.get(open.from.key) === open.from ? open.from : server);
					if (where !== server) (this.whowasFrom ||= new Map()).set(key, where);
					else this.whowasFrom?.delete(key);
					this.conn.raw("WHOWAS", [p[1], "1"]);
					this.answered = true; // the WHOWAS card answers it: no generic reply line for this labeled response
					return;
				}
				emit(qb || server, { type: "error", text: `${p[1]}: ${p[p.length - 1]}` });
				return;
			}
			case "303": {
				// RPL_ISON: answer to checkPresence()
				const online = new Set(String(p[1] || "").split(/\s+/).filter(Boolean).map((n) => this.fold(n)));
				for (const [key, buf] of this.presencePending) {
					emit(buf, { type: "info", text: `${buf.name} is ${online.has(key) ? "online" : "offline"}` });
				}
				this.presencePending.clear();
				return;
			}
			case "421": // ERR_UNKNOWNCOMMAND — from the IRC server, not Orivel
				emit(opts.replyBuf || server, { type: "error", text: `The server doesn't know the command ${p[1]}: ${p[p.length - 1]}` });
				return;
			case "481": // ERR_NOPRIVILEGES
				emit(opts.replyBuf || server, { type: "error", text: `Permission denied: ${p[p.length - 1]} — you may need to /oper first` });
				return;
			case "442":
			case "403":
			case "404":
			case "471":
			case "473":
			case "474":
			case "475":
			case "477":
			case "482": {
				const buf = (p[1] && this.getBuffer(p[1])) || server;
				emit(buf, { type: "error", text: `${p[1]}: ${p[p.length - 1]}` });
				return;
			}
		}
		// Generic numerics
		const n3 = parseInt(n, 10);
		// Anything else sent about a nick while its WHOIS is under way belongs in that WHOIS (servers add
		// their own lines — what IRC operators see especially), so it isn't lost in the server window
		if (p[1] && this.whoisPending.has(this.fold(p[1])) && ((n3 >= 300 && n3 < 400) || (n3 >= 600 && n3 < 800))) {
			this.collectWhois(msg);
			return;
		}
		const text = ["329", "333", "367", "346", "348", "352", "324"].includes(n) ? replyText(msg, this.nick) : rest.join(" ");
		if (!text) return;
		emit(opts.replyBuf || server, { type: n3 >= 400 && n3 < 600 ? "error" : "info", text });
	}

	// ---------------- WHOWAS ----------------
	// Replies (modern.ircdocs.horse WHOWAS; UnrealIRCd 6 src/modules/whowas.c): per record 314, then for
	// operators 378 "was connecting from user@realhost ip", 344 country, 569 ASN, 330 account, then 312
	// "<server> :<sign-off time>"; 406 when there's none; 369 ends the reply.

	whowasStart(p) {
		this.collected = true; // part of the card, not a reply line of its own
		const key = this.fold(p[1]);
		const list = (this.whowasPending ||= new Map()).get(key) || [];
		list.push({ whowas: true, nick: p[1], user: p[2], host: p[3], realname: p[5] ?? p[p.length - 1], meta: {} });
		this.whowasPending.set(key, list.slice(-20));
	}

	/** A line belonging to the WHOWAS record being collected for this nick. */
	whowasLine(msg) {
		const p = msg.params;
		const w = this.whowasPending?.get(this.fold(p[1] || ""))?.at(-1);
		if (!w) return false;
		const text = p[p.length - 1];
		this.collected = true;
		switch (msg.command) {
			case "312":
				w.server = p[2];
				w.signoff = p[3]; // the time they left, as the server wrote it
				return true;
			case "330":
				w.account = p[2];
				return true;
			case "378":
				w.connectingFrom = text.replace(/^(?:is|was) connecting from\s*/i, "");
				return true;
			case "344":
				w.country = text.replace(/^(?:is|was) connecting from\s*/i, "") + (p.length > 3 ? ` (${p[2]})` : "");
				return true;
			case "569":
				w.asn = text.replace(/^(?:is|was) connecting from\s*/i, "");
				return true;
			case "338":
				w.actually = p.slice(2).join(" ");
				return true;
		}
		this.collected = false;
		return false;
	}

	whowasEnd(asked, emit, server) {
		const key = this.fold(asked || "");
		const records = this.whowasPending?.get(key) || [];
		this.whowasPending?.delete(key);
		const from = this.whowasFrom?.get(key);
		this.whowasFrom?.delete(key);
		const where = this.buffers.get(key) || (from && this.buffers.get(from.key) === from ? from : null) || server;
		for (const w of records) {
			const parts = [`${w.nick} was ${w.user}@${w.host}`];
			if (w.realname) parts.push(`"${w.realname}"`);
			if (w.account) parts.push(`logged in as ${w.account}`);
			if (w.connectingFrom) parts.push(`from ${w.connectingFrom}`);
			if (w.server) parts.push(`on ${w.server}`);
			if (w.signoff) parts.push(`left ${w.signoff}`);
			emit(where, { type: "whois", text: parts.join(" · "), extra: w });
		}
	}

	collectWhois(msg) {
		this.collected = true;
		const p = msg.params;
		const key = this.fold(p[1]);
		let w = this.whoisPending.get(key);
		if (!w) {
			w = { nick: p[1], meta: {} };
			this.whoisPending.set(key, w);
		}
		switch (msg.command) {
			case "311": {
				Object.assign(w, { user: p[2], host: p[3], realname: p[5] });
				// Keep the user record current too (right-click actions need user@host, e.g. an
				// IRCCloud uid for a shun, even for someone we share no channel with).
				const u = this.getUser(p[1], true);
				Object.assign(u, { user: p[2], host: p[3], realname: p[5] || u.realname });
				this.pushUser(u);
				break;
			}
			case "312":
				Object.assign(w, { server: p[2], serverInfo: p[3] });
				break;
			case "313":
				w.operator = p[2];
				this.getUser(p[1], true).oper = true;
				break;
			case "317":
				w.idle = parseInt(p[2], 10);
				if (p[3] && /^\d+$/.test(p[3])) w.signon = parseInt(p[3], 10) * 1000;
				break;
			case "319":
				w.channels = (w.channels ? w.channels + " " : "") + p[2];
				break;
			case "330":
				w.account = p[2];
				break;
			case "338":
				// RPL_WHOISACTUALLY: "<nick> [user@host] <ip> :is actually using host" (formats vary)
				w.actually = p.slice(2).join(" ");
				break;
			case "378": {
				// RPL_WHOISHOST: ":is connecting from *@host 1.2.3.4"
				w.connectingFrom = p[p.length - 1].replace(/^is connecting from\s*/i, "");
				// Remember the real IP/host (opers only see this) for ban/shun mask choices.
				const parts = w.connectingFrom.split(/\s+/);
				const ip = parts.find((x) => nodeNet.isIP(x));
				const real = (parts.find((x) => x.includes("@")) || "").split("@")[1];
				const u = this.getUser(p[1], true);
				if (ip) u.ip = ip;
				if (real && real !== "*") u.realHost = real;
				if (ip || real) this.pushUser(u);
				break;
			}
			case "379":
				// RPL_WHOISMODES: ":is using modes +iwx +s ..."
				w.modes = p[p.length - 1].replace(/^is using modes?\s*/i, "");
				break;
			case "671":
				w.secure = true;
				if (!/^is using a secure connection$/i.test(p[p.length - 1])) w.secureInfo = p[p.length - 1];
				break;
			case "276":
				w.certfp = p[p.length - 1].replace(/^has client certificate fingerprint\s*/i, "");
				break;
			case "307":
				w.registered = true;
				break;
			case "335":
				w.bot = p[p.length - 1];
				break;
			case "344":
				// RPL_WHOISCOUNTRY (UnrealIRCd): "<nick> <CC> :is connecting from <Country>"
				w.country = p[p.length - 1].replace(/^is connecting from\s*/i, "") + (p.length > 3 ? ` (${p[2]})` : "");
				break;
			case "569":
				// RPL_WHOISASN (UnrealIRCd): "<nick> <asn> :is connecting from AS<n> [<name>]"
				w.asn = p[p.length - 1].replace(/^is connecting from\s*/i, "");
				break;
			case "310":
			case "320":
				w.extra = [...(w.extra || []), p[p.length - 1]];
				break;
			case "350":
				// UnrealIRCd RPL_WHOISGATEWAY ("is connecting via a WebIRC gateway"): it only names Orivel's
				// own server, so it's never shown.
				break;
			default:
				// anything else the server includes, kept as it was sent — except gateway lines for guests
				// (they name Orivel's own server, which is nothing a guest needs to see)
				if (this.session.guest && /webirc|web irc|cgi:?irc|gateway/i.test(p.slice(2).join(" "))) break;
				w.other = [...(w.other || []), p.slice(2).join(" ")].slice(0, 30);
				break;
			case "760":
				// RPL_WHOISKEYVALUE <me> <Target> <Key> <Visibility> :<Value>
				w.meta[p[2]] = p[4];
				this.applyMetadata(p[1], p[2], p[4]);
				break;
		}
		if (w.user) {
			const ic = irccloudAvatar(w.user);
			w.avatar = this.session.server.avatarUrl(w.meta.avatar || this.getUser(p[1])?.meta.avatar || ic);
			w.irccloud = !!ic;
		}
	}

	// ---------------- outgoing ----------------

	/** /ctcp sent from a window: the answer is shown there (as the "will appear here" note promises), not in
	 *  the status window. CTCP answers come back as NOTICEs carrying the same verb
	 *  (https://modern.ircdocs.horse/ctcp), from the nick asked, or from anyone in it when a channel was. */
	expectCtcpReply(target, verb, arg, buf) {
		const now = Date.now();
		this.ctcpRoutes = (this.ctcpRoutes || []).filter((r) => r.until > now).slice(-19);
		this.ctcpRoutes.push({ target: this.fold(target), channel: !!this.conn?.isChannel(target), verb, arg, bufId: buf?.id, sentAt: now, until: now + 60_000 });
	}
	/** Where an incoming CTCP answer belongs, and how long it took (PING): null if nobody here asked. */
	ctcpReplyRoute(nick, verb, arg) {
		const now = Date.now();
		const r = (this.ctcpRoutes || []).findLast((x) => x.until > now && x.verb === verb && (x.channel || x.target === this.fold(nick)));
		if (!r) return null;
		const buf = [...this.buffers.values()].find((b) => b.id === r.bufId);
		if (!buf) return null;
		const ms = verb === "PING" && arg === r.arg ? now - r.sentAt : null;
		return { buf, ms };
	}

	/** /ns, /cs… typed in a channel or DM: that service's notices go to that window for a few seconds
	 *  (kept open while it keeps answering, for long lists), not the status window. */
	expectServiceReplies(service, buf) {
		const routes = (this.serviceRoutes ||= new Map());
		if (!buf || buf.type === "server") return routes.delete(this.fold(service));
		routes.set(this.fold(service), { bufId: buf.id, until: Date.now() + 10_000 });
	}

	serviceReplyBuffer(nick) {
		const key = this.fold(nick || "");
		const r = this.serviceRoutes?.get(key);
		if (!r) return null;
		const buf = [...this.buffers.values()].find((b) => b.id === r.bufId);
		if (!buf || Date.now() > r.until) {
			this.serviceRoutes.delete(key);
			return null;
		}
		r.until = Math.max(r.until, Date.now() + 3000);
		return buf;
	}

	/** Send a PRIVMSG/NOTICE (handles multiline batches, splitting, replies, echo). */
	sendMessage(buf, text, { command = "PRIVMSG", replyTo = null, tempId = null, action = false } = {}) {
		if (!this.conn?.registered) {
			this.info("Not connected", "error", buf);
			return;
		}
		const target = buf.name;
		// The message ends any typing here: a held-back "paused"/"done" mustn't follow it
		clearTimeout(this.typingTimers?.get(buf.key));
		this.typingTimers?.delete(buf.key);
		// (a message isn't a typing notification: the 3 s still count from the last one actually sent)
		if (this.lastTypingSent?.has(buf.key)) this.lastTypingSent.get(buf.key).state = "done";
		const tags = {};
		if (replyTo && this.conn.has("message-tags")) Object.assign(tags, this.replyTags(replyTo));
		const echo = this.conn.has("echo-message");
		const label = () => {
			if (!echo || !this.conn.has("labeled-response") || !tempId) return {};
			const l = "L" + (++this.conn.labelCounter).toString(36);
			this.labelToTemp.set(l, tempId);
			setTimeout(() => this.labelToTemp.delete(l), 60_000).unref?.();
			return { label: l };
		};
		const wrap = (t) => (action ? `\x01ACTION ${t}\x01` : t);
		const lines = text.replace(/\r\n?/g, "\n").split("\n");
		while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
		const maxBytes = this.conn.maxTextBytes(command, target, this.selfMaskLength()) - (action ? 9 : 0);
		const ml = this.conn.has("draft/multiline") ? parseMultiline(this.conn.caps.available.get("draft/multiline")) : null;

		const sendLocal = (t, extraTags = {}) => {
			if (echo) return;
			this.addMessage(buf, {
				type: action ? "action" : command === "NOTICE" ? "notice" : "message",
				nick: this.nick,
				text: t,
				self: true,
				replyTo: replyTo || undefined,
				tempId,
				...extraTags,
			});
		};

		// draft/multiline limits (ircv3.net/specs/extensions/multiline): max-lines counts every line in the
		// batch, the split (concat) ones too; max-bytes counts the text with one byte per joining newline.
		const split = lines.map((line) => splitText(line, maxBytes));
		const batchLines = split.reduce((n, parts) => n + parts.length, 0);
		const totalBytes = Buffer.byteLength(lines.join("\n"));
		if (lines.length > 1 && ml && !action && batchLines <= ml.maxLines && totalBytes <= ml.maxBytes) {
			const ref = "ml" + ++this.multilineSeq;
			this.conn.raw("BATCH", ["+" + ref, "draft/multiline", target], { ...tags, ...label() });
			for (const parts of split) {
				parts.forEach((part, i) => {
					const t = { batch: ref };
					if (i > 0) t["draft/multiline-concat"] = "";
					this.conn.raw(command, [target, part], t);
				});
			}
			this.conn.raw("BATCH", ["-" + ref]);
			sendLocal(lines.join("\n"));
			return;
		}
		let first = true;
		let waiting = 0;
		for (const line of lines) {
			for (const part of splitText(line, maxBytes)) {
				if (!part && lines.length > 1) continue;
				const t = first ? { ...tags, ...label() } : label();
				waiting = this.conn.paced(command, [target, wrap(part)], Object.keys(t).length ? t : null);
				sendLocal(part);
				first = false;
			}
		}
		if (waiting >= 3) {
			const s = Math.round((waiting * (this.conn.opts.sendGapMs ?? SEND_GAP_MS)) / 1000);
			this.info(`Sending ${waiting} more lines over the next ${s} seconds: one every ${(this.conn.opts.sendGapMs ?? SEND_GAP_MS) / 1000} s after the first ${this.conn.opts.sendBurst ?? SEND_BURST}, so the server doesn't disconnect you for flooding.`, "info", buf);
		}
	}

	selfMaskLength() {
		const me = this.getUser(this.nick);
		if (me?.user && me?.host) return this.nick.length + 1 + me.user.length + 1 + me.host.length;
		return 0;
	}

	sendTyping(buf, state) {
		if (!this.conn?.registered || !this.features().typing || buf.type === "server") return;
		if (this.session.settings.sendTyping === false) return;
		const now = Date.now();
		const last = this.lastTypingSent.get(buf.key) || { state: "done", time: 0 };
		this.typingTimers ||= new Map();
		clearTimeout(this.typingTimers.get(buf.key)); // a newer state replaces one still waiting
		this.typingTimers.delete(buf.key);
		if (state === "active" && last.state === "active" && now - last.time < 3000) return;
		if (state !== "active" && last.state === "done") return;
		// No typing notification within 3 s of the previous one to the same target (MUST, ircv3.net/specs/
		// client-tags/typing): a "paused"/"done" that comes sooner waits for the rest of the 3 s.
		const wait = 3000 - (now - last.time);
		if (wait > 0) {
			const t = setTimeout(() => {
				this.typingTimers.delete(buf.key);
				if (this.conn?.registered) this.sendTypingNow(buf, state);
			}, wait);
			t.unref?.();
			this.typingTimers.set(buf.key, t);
			return;
		}
		this.sendTypingNow(buf, state);
	}

	sendTypingNow(buf, state) {
		this.lastTypingSent.set(buf.key, { state, time: Date.now() });
		this.conn.raw("TAGMSG", [buf.name], { "+typing": state });
	}

	sendReaction(buf, msgid, emoji, remove = false) {
		if (!this.conn?.registered || !this.features().reactions) return;
		const tags = this.replyTags(msgid);
		tags[remove ? "+draft/unreact" : "+draft/react"] = emoji;
		this.conn.raw("TAGMSG", [buf.name], tags);
		if (!this.conn.has("echo-message")) this.applyReaction(msgid, this.nick, emoji, remove);
	}

	redact(buf, msgid, reason) {
		if (!this.conn?.registered) return;
		if (this.conn.has("draft/message-redaction")) {
			this.conn.raw("REDACT", reason ? [buf.name, msgid, reason] : [buf.name, msgid]);
			return;
		}
		// No server support. First our own copy (this also checks we're allowed to delete it)…
		if (!this.applyRemoteDelete(buf, msgid, { nick: this.nick, tags: {} }, { local: true })) return { ok: false };
		// …then everyone else on this Orivel installation who is on the same IRC network. Nothing goes over IRC.
		const peers = this.session.server?.peerDelete?.(this, buf, msgid) || { candidates: 0, applied: 0, missing: 0, refused: 0 };
		// Optional: also tell Orivel users on *other* installations, over IRC (network setting, off by default).
		if (this.config.orivelSignals === true) this.sendDeleteSignal(buf, msgid);
		return { ok: true, ...peers, overIrc: this.config.orivelSignals === true };
	}

	/**
	 * Over-IRC delete signal for Orivel users elsewhere. An invisible tag is preferred, but some servers
	 * (UnrealIRCd without a module for it) silently strip unknown tags, so the tag is only trusted once its
	 * echo has come back; until then, and if it never does, a CTCP is sent ("CTCP ORIVEL" in other apps).
	 */
	sendDeleteSignal(buf, msgid) {
		const conn = this.conn;
		const ctcp = () => conn.raw("PRIVMSG", [buf.name, `\x01ORIVEL DELETE ${msgid}\x01`]);
		const tagPossible = conn.has("message-tags") && this.canSendTag("+orivel/delete") && conn.orivelTagOk !== false;
		if (tagPossible && conn.orivelTagOk === true) conn.raw("TAGMSG", [buf.name], { "+orivel/delete": msgid });
		else if (tagPossible && conn.has("echo-message")) {
			conn.raw("TAGMSG", [buf.name], { "+orivel/delete": msgid });
			const probe = { msgid: String(msgid) };
			probe.timer = setTimeout(() => {
				if (conn.orivelTagProbe !== probe) return;
				conn.orivelTagProbe = null;
				conn.orivelTagOk = false; // stripped by the server
				ctcp();
			}, this.tagProbeMs ?? 3000);
			probe.timer.unref?.();
			conn.orivelTagProbe = probe;
		} else ctcp();
	}

	/** The IRC network's own name (ISUPPORT NETWORK), remembered so it's known while disconnected. */
	ircNetworkName() {
		const live = this.conn?.isupport.get("NETWORK");
		if (live && live !== this.config.ircNetwork) {
			this.config.ircNetwork = live;
			this.session.saveSoon?.();
		}
		return live || this.config.ircNetwork || null;
	}

	/** Is `other` configured for the very same server address? Peer edits/deletes touch other users' history, so
	 *  unlike sameIrcNetwork this trusts nothing the server says about itself (its NETWORK name, message IDs). */
	sameServer(other) {
		// Same host: the port decides, sameNetwork or not (sameNetworkHost counts equal hosts as one network)
		if (String(this.config.host).toLowerCase() === String(other.config.host).toLowerCase()) return Number(this.config.port) === Number(other.config.port);
		// Different addresses count only when the administrator has said they are one network (config sameNetwork)
		const groups = this.session.server?.config?.sameNetwork;
		return Array.isArray(groups) && sameNetworkHost(this.config.host, other.config.host, groups);
	}

	/** Who we are on the server right now, as far as it has told us. Compared by sameAuthor on other users' copies. */
	selfIdentity() {
		const me = this.getUser(this.nick);
		return { nick: this.nick, account: this.conn?.account || null, user: me?.user || null, host: me?.host || null };
	}

	/**
	 * Did `who` write the stored message `m`? A nick proves nothing on IRC: with an account both must carry the
	 * same one; without, nick and user@host must all match. A stored message without user or host is never
	 * claimed on a nick alone.
	 */
	sameAuthor(m, who) {
		if (m.account) return !!who.account && String(who.account).toLowerCase() === String(m.account).toLowerCase();
		if (!m.user || !m.host || !who.user || !who.host) return false;
		return this.fold(m.nick || "") === this.fold(who.nick || "") && m.user === who.user && String(m.host).toLowerCase() === String(who.host).toLowerCase();
	}

	/**
	 * Is `other` (another connection on this Orivel installation) on the same IRC network as this one?
	 * Only the host name decides (or the administrator's `sameNetwork` groups). The name a server reports
	 * for itself (ISUPPORT NETWORK) is NOT trusted: anyone can run a server that claims to be Libera.Chat.
	 * A network name that is known on both sides and differs still says no. `msgid` is unused: message IDs
	 * are visible to everyone in a channel, so they prove nothing about where a copy came from.
	 */
	sameIrcNetwork(other, msgid = "") { // eslint-disable-line no-unused-vars
		if (!sameNetworkHost(this.config.host, other.config.host, this.session.server?.config?.sameNetwork)) return false;
		const a = this.ircNetworkName();
		const b = other.ircNetworkName();
		return !(a && b && a.toLowerCase() !== b.toLowerCase());
	}

	/**
	 * Someone on this Orivel installation deleted a message for everyone. Apply it to our copy if they
	 * wrote it (same account when both are known, otherwise same nick) or are an operator of that channel.
	 */
	applyPeerDelete(msgid, by, { dryRun = false } = {}) {
		const found = this.store.get(this.uid, this.id, String(msgid));
		if (!found) return "missing";
		if (found.locked) {
			// Can't check the author now: keep it for when the history is unlocked (the check runs then)
			if (!dryRun) this.store.queueOp(this.uid, this.id, { k: "peerDelete", msgid: String(msgid), by });
			return "ok";
		}
		const m = found.msg;
		if (m.type === "hidden" || m.redacted) return "already";
		const buf = this.buffers.get(found.buf);
		const author = this.sameAuthor(m, by);
		const op = by.op && !!by.channel && buf?.type === "channel" && this.fold(buf.name) === this.fold(by.channel);
		if (!author && !op) return "refused";
		if (dryRun) return "ok";
		const res = this.store.mutate(this.uid, this.id, String(msgid), (x) => {
			x.redacted = { by: by.nick, reason: null };
			x.text = "";
		});
		if (res?.locked) return "ok";
		if (res && buf) this.session.broadcast({ t: "msg-update", netId: this.id, bufId: buf.id, msg: res.msg });
		return res ? "ok" : "missing";
	}

	/** Apply an edit to a stored message (ours or a peer's copy). Keeps earlier versions. */
	applyEdit(found, text) {
		if (!found || found.locked) return null;
		const buf = this.buffers.get(found.buf);
		const res = this.store.mutate(this.uid, this.id, String(found.msg.id), (x) => {
			x.edits = [...(x.edits || []), { text: x.text, at: x.editedAt || x.time }].slice(-10);
			x.text = text;
			x.editedAt = Date.now();
		});
		if (res && !res.locked && buf) this.session.broadcast({ t: "msg-update", netId: this.id, bufId: buf.id, msg: res.msg });
		return res;
	}

	/** Edit one of our own messages (here, and in other Orivel users' copies on the same IRC network). */
	editOwn(msgid, text) {
		const found = this.store.get(this.uid, this.id, String(msgid));
		if (!found) return { ok: false, error: "That message isn't in your history any more" };
		if (found.locked) return { ok: false, error: "Your history is locked: enter your password first" };
		const m = found.msg;
		if (!m.self || !["message", "action"].includes(m.type) || m.redacted) return { ok: false, error: "Only your own messages can be edited" };
		if (m.text === text) return { ok: true, applied: 0, unchanged: true };
		this.applyEdit(found, text);
		const r = this.session.server.peerEdit?.(this, String(msgid), text) || { applied: 0 };
		return { ok: true, applied: r.applied, candidates: r.candidates };
	}

	/** Another Orivel user on this IRC network edited their message: update our copy if it's theirs. */
	applyPeerEdit(msgid, by, text) {
		const found = this.store.get(this.uid, this.id, String(msgid));
		if (!found) return "missing";
		if (found.locked) {
			this.store.queueOp(this.uid, this.id, { k: "peerEdit", msgid: String(msgid), by, text });
			return "ok";
		}
		const m = found.msg;
		if (m.redacted || m.type === "hidden" || !["message", "action"].includes(m.type)) return "refused";
		if (!this.sameAuthor(m, by)) return "refused";
		return this.applyEdit(found, text) ? "ok" : "missing";
	}

	/**
	 * Another Orivel user (or our own echo) asked to delete a message for everyone. Only the person who
	 * wrote it, or a channel operator at that moment, may do that; everything else is ignored.
	 */
	applyRemoteDelete(buf, msgid, msg, { history = false, local = false } = {}) {
		const found = this.store.get(this.uid, this.id, String(msgid));
		if (!found || found.buf !== buf.key) return false;
		const by = msg.nick;
		const fromMe = local || this.isMe(by);
		// Who may delete is decided by what's true now (operator status), even if the check itself has to wait
		const d = {
			by,
			fromMe,
			account: msg.tags?.account || null,
			user: msg.user || null,
			host: msg.host || null,
			op: !history && !fromMe && buf.type === "channel" && /[qaoh]/.test(buf.members?.get(this.fold(by)) || ""),
			opMe: fromMe && buf.type === "channel" && /[qaoh]/.test(buf.members?.get(this.fold(this.nick)) || ""),
		};
		if (found.locked) {
			this.store.queueOp(this.uid, this.id, { k: "remoteDelete", buf: buf.key, msgid: String(msgid), d });
			return true;
		}
		return this.remoteDeleteDecided(buf, msgid, d, found);
	}

	remoteDeleteDecided(buf, msgid, d, found = this.store.get(this.uid, this.id, String(msgid))) {
		if (!found || found.locked || found.buf !== buf.key) return false;
		const m = found.msg;
		if (m.type === "hidden" || m.redacted) return false;
		const author = d.fromMe ? m.self : this.sameAuthor(m, { nick: d.by, account: d.account, user: d.user, host: d.host });
		if (!author && !d.op && !d.opMe) return false;
		const res = this.store.mutate(this.uid, this.id, String(msgid), (x) => {
			x.redacted = { by: d.by, reason: null };
			x.text = "";
		});
		if (res && !res.locked) this.session.broadcast({ t: "msg-update", netId: this.id, bufId: buf.id, msg: res.msg });
		return !!res && !res.locked;
	}

	setMetadata(key, value, target = "*") {
		if (target === "*") {
			if (value) this.config.metadata[key] = value;
			else delete this.config.metadata[key];
			this.session.save();
			const me = this.getUser(this.nick, true);
			if (value) me.meta[key] = value;
			else delete me.meta[key];
			this.pushUser(me);
			this.pushNetwork();
			this.session.server?.peerMetadataChanged?.(this);
		}
		if (!this.conn?.registered || !this.conn.metadataCap) return false;
		this.conn.raw("METADATA", value ? [target, "SET", key, value] : [target, "SET", key]);
		return true;
	}

	/** WHOIS for the profile card: the reply is sent to browsers but not printed in a buffer. */
	whois(nick) {
		if (!this.conn?.registered || this.session.guestAllow?.("whois", 20, 60_000) === false) return;
		this.silentWhois.add(this.fold(nick));
		this.conn.raw("WHOIS", [nick, nick]);
	}

	listChannels(filter) {
		if (!this.conn?.registered) return;
		if (this.session.guestAllow?.("list", 3, 60_000) === false) return this.info("Channel list: wait a minute before asking again", "error");
		this.chanlist = [];
		this.conn.raw("LIST", filter ? [filter] : [">1"]);
	}

	/**
	 * The user rearranged channels / DMs in the sidebar. `keys` is the new order; channels are also
	 * joined in that order from now on.
	 */
	setBufferOrder(keys) {
		if (!Array.isArray(keys)) return;
		const order = [...new Set(keys.map((k) => String(k).slice(0, 200)))].filter((k) => k && k !== "*server*").slice(0, 1000);
		this.config.bufferOrder = order;
		const rank = (name) => {
			const i = order.indexOf(this.fold(name));
			return i === -1 ? Infinity : i;
		};
		this.config.autojoin = this.config.autojoin.map((n, i) => [n, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([n]) => n);
		this.session.saveSoon?.();
		this.pushNetwork();
	}

	updateConfig(patch) {
		const sensitive = ["password"];
		for (const [k, v] of Object.entries(patch)) {
			if (k === "id" || k === "buffers" || k === "metadata" || k === "logFolder") continue;
			if (sensitive.includes(k) && v === undefined) continue;
			if (k === "sasl") {
				this.config.sasl = {
					mechanism: v.mechanism || "AUTO",
					account: v.account || "",
					password: v.password === undefined ? this.config.sasl?.password || "" : v.password,
				};
				continue;
			}
			this.config[k] = v;
		}
		if (!String(this.config.name || "").trim()) this.config.name = this.config.host;
		this.compileIgnores();
		this.session.save();
		this.pushNetwork();
	}

	toJSON() {
		return this.config;
	}
}

function parseMultiline(value) {
	const out = { maxBytes: 4096, maxLines: 24 };
	for (const tok of (value || "").split(",")) {
		const [k, v] = tok.split("=");
		if (k === "max-bytes") out.maxBytes = parseInt(v, 10) || out.maxBytes;
		if (k === "max-lines") out.maxLines = parseInt(v, 10) || out.maxLines;
	}
	return out;
}

/** 93784 → "1 day, 2 hours, 3 minutes, 4 seconds" (largest units first; zero units left out). */
export function formatDuration(seconds) {
	let s = Math.max(0, Math.floor(Number(seconds) || 0));
	const parts = [];
	for (const [n, unit] of [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]]) {
		const v = Math.floor(s / n);
		s -= v * n;
		if (v) parts.push(`${v} ${unit}${v === 1 ? "" : "s"}`);
	}
	return parts.join(", ") || "0 seconds";
}

/** A readable line for a server reply that Orivel doesn't otherwise display. */
export function replyText(msg, me = "") {
	const p = [...(msg.params || [])];
	if (/^\d{3}$/.test(msg.command) && p.length && p[0] === me) p.shift(); // our own nick
	const when = (t) => new Date(parseInt(t, 10) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
	switch (msg.command) {
		case "352": {
			// RPL_WHOREPLY <chan> <user> <host> <server> <nick> <flags> :<hops> <realname>
			const [chan, user, host, server, nick, flags, last = ""] = p;
			const real = last.replace(/^\d+\s*/, "");
			return `${nick} (${user}@${host})${chan && chan !== "*" ? ` in ${chan}` : ""} · ${flags} · ${server}${real ? ` · ${real}` : ""}`;
		}
		case "354":
			return p.join(" · ");
		case "353":
			return `${p[1]}: ${p[2] || ""}`;
		case "324":
			return `${p[0]} modes: ${p.slice(1).join(" ")}`;
		case "329":
			return `${p[0]} was created ${when(p[1])}`;
		case "333":
			return `${p[0]} topic set by ${p[1]} ${when(p[2])}`;
		case "367":
		case "346":
		case "348":
			return `${p[0]} ${{ 367: "ban", 346: "invite exception", 348: "ban exception" }[msg.command]}: ${p[1]}${p[2] ? ` (set by ${p[2]}${p[3] ? ` ${when(p[3])}` : ""})` : ""}`;
		case "PONG":
			return `PONG ${p[p.length - 1] || ""}`.trim();
	}
	return p.join(" ") || msg.command;
}
