// Low-level IRCv3 connection: transport, CAP 302 negotiation, SASL, ISUPPORT,
// batches, labeled-response, STS, keepalive and reconnection.
import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import { parse, serialize, makeCasefold } from "./parser.js";
import { chooseMechanism, createMechanism, authenticateChunks } from "./sasl.js";
import { guardedLookup, isPrivateAddress } from "../util.js";

/** Capabilities we request when offered. Order does not matter. */
export const WANTED_CAPS = [
	"account-notify",
	"account-tag",
	"away-notify",
	"batch",
	"cap-notify",
	"chghost",
	"echo-message",
	"extended-join",
	"extended-monitor",
	"invite-notify",
	"labeled-response",
	"message-tags",
	"multi-prefix",
	"server-time",
	"setname",
	"userhost-in-names",
	"sasl",
	// chathistory is still a draft: only the draft/ name may be requested (ircv3.net/specs/extensions/chathistory)
	"draft/chathistory",
	"draft/event-playback",
	"draft/read-marker",
	"draft/message-redaction",
	"draft/multiline",
	"draft/channel-rename",
	"draft/extended-isupport",
	"draft/no-implicit-names",
	"no-implicit-names", // listed without a draft marker in the IRCv3 registry: either name
	"znc.in/server-time-iso",
	"znc.in/self-message",
];

/**
 * Metadata flavours, best first. We request one of them, plus draft/metadata-notify-2 alongside
 * UnrealIRCd's draft/metadata: there, draft/metadata only states limits (maxsub=N) and notify-2
 * is what turns delivery on.
 */
export const METADATA_CAPS = ["draft/metadata-3", "draft/metadata-2", "draft/metadata", "draft/metadata-notify-2"];

/** Metadata keys we subscribe to. */
export const METADATA_KEYS = [
	"avatar",
	"display-name",
	"status",
	"pronouns",
	"color",
	"url",
	"website",
	"bot",
	"homepage",
];

const utf8 = new TextDecoder("utf-8", { fatal: true });
const latin1 = new TextDecoder("latin1");

function decodeLine(buf) {
	try {
		return utf8.decode(buf);
	} catch {
		return latin1.decode(buf);
	}
}

/** ERROR texts that mean "you're not allowed in (right now)", as opposed to a dropped link. */
// Chat lines you send in a row: the first SEND_BURST go at once, then one every SEND_GAP_MS (irssi's
// defaults are 5 and 2.2 s). Servers disconnect a client that sends too much at once ("Excess Flood"),
// and channel flood protection (UnrealIRCd's +f, InspIRCd's +f) kicks for it.
export const SEND_BURST = 5;
export const SEND_GAP_MS = 2000;

export const REFUSAL_RE = /no access|cgi:irc|k-?lined|g-?lined|z-?lined|banned|throttl|too many (?:connections|host|user)|reconnecting too fast|not authori[sz]ed|access denied|you are not welcome/i;

export class IrcConnection extends EventEmitter {
	/**
	 * @param {object} opts
	 * host, port, tls, rejectUnauthorized, nick, username, realname, password,
	 * sasl: {mechanism, account, password}, clientCert: {cert,key}, webirc: {password, gateway, hostname, ip},
	 * metadata: {key: value} to publish, stsPolicy: {port, expires}, autoReconnect
	 */
	constructor(opts) {
		super();
		this.opts = { autoReconnect: true, port: 6697, tls: true, rejectUnauthorized: true, ...opts };
		this.resetState();
		this.reconnectAttempts = 0;
		this.stopped = true;
	}

	resetState() {
		this.registered = false;
		this.caps = { available: new Map(), enabled: new Set(), requested: new Set() };
		this.capLsDone = false;
		this.isupport = new Map();
		this.casefold = makeCasefold("rfc1459");
		this.prefixModes = [
			{ mode: "o", symbol: "@" },
			{ mode: "v", symbol: "+" },
		];
		this.chanTypes = "#&";
		this.batches = new Map();
		this.labels = new Map();
		this.labelCounter = 0;
		this.nick = this.opts?.nick ?? null;
		this.saslState = null;
		this.lastActivity = Date.now();
		this.metadata = { cap: null, info: {}, subscribed: new Set() };
		this.nickAttempt = 0;
		this.capEnded = false;
		this.account = null;
		this.socketReady = false;
	}

	get usingTls() {
		return !!this.effectiveTls;
	}

	has(cap) {
		return this.caps.enabled.has(cap);
	}

	/** First enabled cap in the list, or null. */
	hasAny(...caps) {
		return caps.find((c) => this.caps.enabled.has(c)) ?? null;
	}

	get metadataCap() {
		return METADATA_CAPS.find((c) => this.caps.enabled.has(c)) ?? null;
	}

	get chathistoryCap() {
		return this.hasAny("chathistory", "draft/chathistory");
	}

	/** The server to use for the next attempt: the primary, or a fallback from opts.servers. */
	currentServer() {
		const list = [{ host: this.opts.host, port: this.opts.port, tls: this.opts.tls }, ...(this.opts.servers || [])].filter((s) => s && s.host);
		const s = list[(this.serverIndex || 0) % list.length] || list[0];
		return { host: s.host, port: s.port ?? this.opts.port, tls: s.tls ?? this.opts.tls, count: list.length };
	}

	/**
	 * STS told us to use TLS on `port`: upgrade the server we're on. A fallback server keeps its own tls
	 * setting, so rewriting only the primary reconnected to the fallback in plain text, which advertised
	 * STS again, in a loop with no delay.
	 */
	upgradeCurrentServer(port) {
		const servers = (this.opts.servers || []).filter((s) => s && s.host);
		const i = (this.serverIndex || 0) % (servers.length + (this.opts.host ? 1 : 0));
		if (this.opts.host && i === 0) this.opts = { ...this.opts, tls: true, port };
		else {
			const k = this.opts.host ? i - 1 : i;
			this.opts = { ...this.opts, servers: servers.map((s, j) => (j === k ? { ...s, tls: true, port } : s)) };
		}
	}

	connect() {
		this.stopped = false;
		clearTimeout(this.reconnectTimer);
		this.resetState();
		const cur = this.currentServer();
		const { host } = cur;
		let { port, tls: useTls } = cur;
		// Honour a persisted STS policy (https://ircv3.net/specs/extensions/sts)
		const sts = this.opts.stsPolicy;
		if (!useTls && sts && sts.expires > Date.now()) {
			useTls = true;
			port = sts.port;
			this.emit("notice-local", `STS policy active: upgrading to TLS on port ${port}`);
		}
		this.effectiveTls = useTls;
		this.connectedHost = host;
		this.connectedPort = port; // what an STS persistence policy must point at (may be a fallback server's port)
		this.emit("connecting", { host, port, tls: useTls });

		// allowPrivate === false: this is a user-chosen server, so it must not be this machine or its private network
		const guard = this.opts.allowPrivate === false;
		const lookup = guard ? guardedLookup(false) : undefined;
		let sock;
		if (guard && net.isIP(host) && isPrivateAddress(host)) {
			// A literal address skips DNS (and the lookup guard), so it is checked here
			sock = new net.Socket();
			process.nextTick(() => sock.destroy(Object.assign(new Error("Refusing to connect to a private address (the administrator can allow it: allowPrivateServers)"), { code: "EPRIVATE" })));
		} else if (useTls) {
			sock = tls.connect({
				host,
				port,
				lookup,
				// tlsServername: connect to one address, verify the certificate as another name (e.g. this
				// server's own IP, whose certificate is for the network's round-robin name). Primary only:
				// fallback servers present their own names.
				servername: host === this.opts.host && this.opts.tlsServername ? this.opts.tlsServername : net.isIP(host) ? undefined : host,
				rejectUnauthorized: this.opts.rejectUnauthorized,
				cert: this.opts.clientCert?.cert,
				key: this.opts.clientCert?.key,
				ALPNProtocols: ["irc"],
			});
		} else {
			sock = net.connect({ host, port, lookup });
		}
		sock.setNoDelay(true);
		sock.setKeepAlive(true, 30_000);
		this.socket = sock;
		this.pending = Buffer.alloc(0);
		this.wireSocket();
		this.startTimers();
	}

	/**
	 * Attach our listeners to the socket. Every handler only forwards to a method, so a hot
	 * update (server/hot.js) can call this again to move a live socket onto the new code.
	 */
	wireSocket() {
		const sock = this.socket;
		if (!sock) return;
		const old = this.sockHandlers;
		if (old) for (const [ev, fn] of Object.entries(old)) sock.off(ev, fn);
		const h = (this.sockHandlers = {
			data: (chunk) => this.onData(chunk),
			error: (err) => this.onSocketError(err),
			close: () => this.onClose(),
		});
		if (!this.socketReady) {
			h[this.effectiveTls ? "secureConnect" : "connect"] = () => this.onSocketConnect();
		}
		for (const [ev, fn] of Object.entries(h)) sock.on(ev, fn);
	}

	onSocketError(err) {
		// Refused by our own rule (a private address): retrying can't change that, so don't
		if (err?.code === "EPRIVATE") this.policyRefused = err.message;
		this.emit("socket-error", err);
	}

	startTimers() {
		clearInterval(this.pingTimer);
		this.pingTimer = setInterval(() => this.keepalive(), 30_000);
		this.pingTimer.unref?.();
	}

	onSocketConnect() {
		this.socketReady = true;
		this.socket?.off(this.effectiveTls ? "secureConnect" : "connect", this.sockHandlers?.secureConnect || this.sockHandlers?.connect);
		this.emit("socket-connected");
		this.startRegistration();
	}

	onData(chunk) {
		this.lastActivity = Date.now();
		let pending = this.pending?.length ? Buffer.concat([this.pending, chunk]) : chunk;
		let idx;
		while ((idx = pending.indexOf(10)) !== -1) {
			let lineBuf = pending.subarray(0, idx);
			if (lineBuf[lineBuf.length - 1] === 13) lineBuf = lineBuf.subarray(0, -1);
			pending = pending.subarray(idx + 1);
			if (lineBuf.length) this.handleLine(decodeLine(lineBuf));
		}
		if (pending.length > 65536) pending = Buffer.alloc(0); // runaway line guard
		this.pending = pending;
	}

	/** Called by server/hot.js after this object's code was replaced. */
	hotAttach() {
		if (this.socket && !this.socket.destroyed) {
			this.pending ??= Buffer.alloc(0);
			if (this.socketReady === undefined) this.socketReady = true;
			this.wireSocket();
			this.startTimers();
			this.catchUpMetadata();
			// Releases before 1.4.22 dropped ISUPPORT sent in a batch: ask for it again (UnrealIRCd
			// answers VERSION with its 005 lines). The version line itself isn't shown.
			if (this.registered && !this.isupport.size && !this.isupportRequested) {
				this.isupportRequested = true;
				this.quietVersion = true;
				this.raw("VERSION", []);
			}
		}
	}

	/**
	 * Releases before 1.4.18 never subscribed on UnrealIRCd, so connections they left open get no
	 * avatars. Fix that in place: ask for draft/metadata if it's offered (the ACK then sets up the
	 * subscriptions), else just subscribe. Values set before this arrive on their next change or
	 * reconnect; new ones arrive straight away.
	 */
	catchUpMetadata() {
		// subOk: the server confirmed a subscription (770); until then every hot update retries.
		// resync 2: subscribed once more by 1.4.20, which makes the server resend members' values.
		if (!this.registered || !this.metadata || (this.metadata.subOk && this.metadata.resync === 2)) return;
		if (this.caps.available.has("draft/metadata") && !this.caps.enabled.has("draft/metadata") && !METADATA_CAPS.slice(0, 2).some((c) => this.caps.enabled.has(c))) {
			const want = ["draft/metadata", ...(this.caps.enabled.has("draft/metadata-notify-2") ? [] : ["draft/metadata-notify-2"])];
			this.raw("CAP", ["REQ", want.join(" ")]); // not via requestCaps: nothing should wait on this ACK
		}
		// The server handles lines in order, so this SUB already sees the cap requested above.
		this.metadata.setupDone = false;
		this.setupMetadata({ force: true, publish: false });
	}

	keepalive() {
		const idle = Date.now() - this.lastActivity;
		if (idle > 240_000) {
			this.emit("notice-local", "Ping timeout — reconnecting");
			this.socket?.destroy();
		} else if (idle > 90_000 && this.registered) {
			this.raw("PING", ["orivel-" + Date.now()]);
		}
	}

	onClose() {
		clearInterval(this.pingTimer);
		this.dropPaced(); // lines still waiting belonged to that connection
		const wasRegistered = this.registered;
		this.registered = false;
		this.emit("close", { wasRegistered });
		if (this.policyRefused && !this.stopped) {
			const why = this.policyRefused;
			this.policyRefused = null;
			this.stopped = true;
			this.emit("refused", { reason: why, final: true });
			return;
		}
		if (this.stopped || !this.opts.autoReconnect) return;
		if (this.stsReconnect) {
			const { port } = this.stsReconnect;
			this.stsReconnect = null;
			this.upgradeCurrentServer(port);
			this.connect();
			return;
		}
		// With fallback servers, move on to the next one. If we were connected (e.g. that server is
		// being restarted), try the next server almost straight away.
		if (this.refused) {
			const why = this.refused;
			this.refused = null;
			if (this.opts.stopOnRefusal) {
				this.stopped = true;
				this.emit("refused", { reason: why, final: true });
				return;
			}
			this.refusals = (this.refusals || 0) + 1;
			const delay = Math.min(1_800_000, 60_000 * 2 ** (this.refusals - 1)) * (0.9 + Math.random() * 0.2);
			this.emit("reconnecting", { delay: Math.round(delay), attempt: this.refusals, refused: why });
			this.reconnectTimer = setTimeout(() => this.connect(), delay);
			return;
		}
		const { count } = this.currentServer();
		if (count > 1) {
			this.serverIndex = ((this.serverIndex || 0) + 1) % count;
			if (wasRegistered) {
				this.emit("reconnecting", { delay: 1500, attempt: 1, host: this.currentServer().host });
				this.reconnectTimer = setTimeout(() => this.connect(), 1500);
				return;
			}
		}
		const delay = Math.min(300_000, 2000 * 2 ** this.reconnectAttempts) * (0.75 + Math.random() * 0.5);
		this.reconnectAttempts++;
		this.emit("reconnecting", { delay: Math.round(delay), attempt: this.reconnectAttempts });
		this.reconnectTimer = setTimeout(() => this.connect(), delay);
	}

	quit(message = "Orivel IRC") {
		this.stopped = true;
		clearTimeout(this.reconnectTimer);
		if (this.socket && !this.socket.destroyed) {
			this.raw("QUIT", [message]);
			const s = this.socket;
			setTimeout(() => s.destroy(), 1000);
		}
	}

	raw(command, params = [], tags = null) {
		if (!this.socket || this.socket.destroyed) return false;
		// Strip client-only tags if the server didn't negotiate message-tags.
		if (tags && !this.has("message-tags")) {
			tags = Object.fromEntries(Object.entries(tags).filter(([k]) => k === "label" && this.has("labeled-response")));
		}
		if (this.registered && /^nick$/i.test(command) && params[0]) this.askedNick = params[0];
		const line = serialize(command, params, tags);
		this.socket.write(line + "\r\n");
		this.emit("raw-out", line);
		return true;
	}

	/** Send a chat line, spaced out after a burst (see SEND_BURST). Returns how many lines are waiting. */
	paced(command, params, tags = null) {
		const p = this.refillPace();
		if (!p.queue.length && p.tokens >= 1) {
			p.tokens -= 1;
			this.raw(command, params, tags);
			return 0;
		}
		p.queue.push([command, params, tags]);
		this.drainPaced();
		return p.queue.length;
	}

	refillPace() {
		const now = Date.now();
		const burst = this.opts.sendBurst ?? SEND_BURST;
		const p = (this.pace ||= { tokens: burst, at: now, queue: [], timer: null });
		p.tokens = Math.min(burst, p.tokens + (now - p.at) / (this.opts.sendGapMs ?? SEND_GAP_MS));
		p.at = now;
		return p;
	}

	drainPaced() {
		const p = this.pace;
		if (!p || p.timer || !p.queue.length) return;
		const wait = Math.max(0, (1 - p.tokens) * (this.opts.sendGapMs ?? SEND_GAP_MS));
		p.timer = setTimeout(() => {
			p.timer = null;
			this.refillPace();
			while (p.queue.length && p.tokens >= 1) {
				p.tokens -= 1;
				this.raw(...p.queue.shift());
			}
			this.drainPaced();
		}, Math.ceil(wait));
		p.timer.unref?.();
	}

	dropPaced() {
		if (!this.pace) return;
		clearTimeout(this.pace.timer);
		this.pace = null;
	}

	/** Send with a label (labeled-response). Returns the label or null. */
	sendLabeled(command, params, tags = {}) {
		if (!this.has("labeled-response")) {
			this.raw(command, params, tags);
			return null;
		}
		const label = "L" + (++this.labelCounter).toString(36);
		this.raw(command, params, { ...tags, label });
		return label;
	}

	// ---------- registration ----------

	startRegistration() {
		const o = this.opts;
		const webircPass = o.webirc ? (o.webirc.byHost?.[this.currentServer().host] ?? (o.webirc.byHost ? null : o.webirc.password)) : null;
		if (webircPass) {
			this.raw("WEBIRC", [webircPass, o.webirc.gateway || "webirc", o.webirc.hostname, o.webirc.ip]);
		}
		this.raw("CAP", ["LS", "302"]);
		if (o.password) this.raw("PASS", [o.password]);
		this.raw("NICK", [o.nick]);
		this.raw("USER", [o.username || o.nick, "0", "*", o.realname || o.nick]);
		this.nick = o.nick;
	}

	handleLine(line) {
		const msg = parse(line);
		if (!msg) return;
		this.emit("raw-in", line);
		msg.time = msg.tags.time ? new Date(msg.tags.time) : new Date();
		if (isNaN(msg.time)) msg.time = new Date();

		// labeled-response: an ACK or a lone labeled message completes the label.
		const label = msg.tags.label;

		// Batches (https://ircv3.net/specs/extensions/batch)
		if (msg.command === "BATCH") {
			const ref = msg.params[0] || "";
			if (ref[0] === "+") {
				const id = ref.slice(1);
				const parent = msg.tags.batch ? this.batches.get(msg.tags.batch) : null;
				this.batches.set(id, {
					id,
					type: msg.params[1],
					params: msg.params.slice(2),
					tags: msg.tags,
					messages: [],
					parent,
					label,
				});
			} else if (ref[0] === "-") {
				const id = ref.slice(1);
				const b = this.batches.get(id);
				this.batches.delete(id);
				if (!b) return;
				// Lines inside a batch skip handleCore on the way in, so run it now: UnrealIRCd sends
				// its ISUPPORT (005) inside a draft/isupport batch, and without this Orivel never
				// learned NETWORK, CASEMAPPING, PREFIX… on such servers. Not for history: a replayed
				// NICK from last week mustn't change our nick now.
				if (!/chathistory/.test(b.type || "")) b.messages = b.messages.filter((m) => m.batch || !this.handleCore(m));
				if (b.parent) b.parent.messages.push({ batch: b });
				else this.emit("batch", b);
				if (b.label) this.completeLabel(b.label, b);
			}
			return;
		}
		if (msg.tags.batch && this.batches.has(msg.tags.batch)) {
			this.batches.get(msg.tags.batch).messages.push(msg);
			return;
		}
		if (this.handleCore(msg)) return;
		this.emit("message", msg);
		if (label) this.completeLabel(label, msg);
	}

	completeLabel(label, payload) {
		this.emit("label", label, payload);
	}

	/** Core protocol handling. Return true to swallow the message. */
	handleCore(msg) {
		const p = msg.params;
		switch (msg.command) {
			case "351": // RPL_VERSION: ours, sent only to get ISUPPORT again (see hotAttach)
				if (!this.quietVersion) return false;
				this.quietVersion = false;
				return true;
			case "PING":
				this.raw("PONG", p);
				return true;
			case "PONG":
				return true;
			case "CAP":
				this.handleCap(msg);
				return true;
			case "AUTHENTICATE":
				this.handleAuthenticate(p[0]);
				return true;
			case "900": // RPL_LOGGEDIN
				this.account = p[2];
				this.emit("account", p[2]);
				return false;
			case "901": // RPL_LOGGEDOUT <nick> <nick!user@host> :You are now logged out (IRCv3 SASL)
				this.account = null;
				this.emit("account", null);
				return false;
			case "903": // RPL_SASLSUCCESS
				this.saslState = "done";
				this.emit("sasl", { success: true });
				if (!this.registered) this.capEnd();
				return false;
			case "902":
			case "904":
			case "905":
			case "906":
			case "908":
				if (this.saslState && this.saslState !== "done") {
					this.saslState = "failed";
					this.emit("sasl", { success: false, reason: p.slice(1).join(" ") });
					if (!this.registered) this.capEnd();
				}
				return false;
			case "907": // already authenticated
				if (!this.registered) this.capEnd();
				return false;
			case "001":
				this.registered = true;
				// Back-off starts over only once a server has let us in: one that accepts the connection and
				// then drops it before registration would otherwise be retried every couple of seconds forever
				this.reconnectAttempts = 0;
				this.refusals = 0;
				this.nick = p[0];
				// Subscribe before anything joins: the server only sends members' metadata on JOIN
				// for keys we're already subscribed to.
				if (this.metadataCap) this.setupMetadata();
				this.emit("registered", { nick: p[0], message: p[1] });
				return false;
			case "005":
				this.handleIsupport(p.slice(1, -1));
				return false;
			case "770": // RPL_METADATASUBOK: the server has our subscriptions
			case "772": // RPL_METADATASUBS (the list of them)
				this.metadata.subOk = true;
				return false;
			case "433": // ERR_NICKNAMEINUSE
			case "432":
				if (!this.registered) {
					this.nickAttempt++;
					const base = this.opts.nick.slice(0, 12);
					const alt = this.nickAttempt === 1 ? base + "_" : base + Math.floor(Math.random() * 1000);
					this.nick = alt;
					this.raw("NICK", [alt]);
				}
				return false;
			case "NICK":
				// InspIRCd 3 holds back the reply to a labeled command and fills in its source only when
				// sending it, after the rename: our own /nick comes back as ":new!u@h NICK new"
				// (users.cpp ChangeNick, m_ircv3_labeledresponse.cpp). It's ours, from the nick we had.
				if (msg.nick && msg.nick === p[0] && this.askedNick && this.casefold(p[0]) === this.casefold(this.askedNick) && this.casefold(msg.nick) !== this.casefold(this.nick)) {
					msg.prefix = this.nick + (msg.prefix || "").slice(msg.nick.length);
					msg.nick = this.nick;
				}
				if (msg.nick && this.casefold(msg.nick) === this.casefold(this.nick)) {
					this.nick = p[0];
					this.askedNick = null;
				}
				return false;
			case "ERROR":
				// A refusal (ban, WEBIRC/CGI:IRC denied, throttle, connection limit) won't go away in 2s,
				// and retrying fast only adds "reconnecting too fast" on top.
				if (REFUSAL_RE.test(p[0] || "")) this.refused = p[0];
				this.emit("server-error", p[0]);
				return false;
		}
		return false;
	}

	handleCap(msg) {
		const p = msg.params;
		const sub = (p[1] || "").toUpperCase();
		const isMore = p[2] === "*";
		const list = (isMore ? p[3] : p[2]) || "";
		const parseCaps = (s) =>
			s
				.split(" ")
				.filter(Boolean)
				.map((tok) => {
					const eq = tok.indexOf("=");
					return eq === -1 ? [tok, ""] : [tok.slice(0, eq), tok.slice(eq + 1)];
				});

		if (sub === "LS" || sub === "NEW") {
			const fresh = [];
			for (const [name, value] of parseCaps(list)) {
				this.caps.available.set(name, value);
				fresh.push(name);
			}
			this.handleSts();
			if (sub === "LS" && isMore) return;
			if (sub === "LS") this.capLsDone = true;
			const req = this.pickCaps(sub === "NEW" ? fresh : [...this.caps.available.keys()]);
			if (req.length) this.requestCaps(req);
			else if (!this.registered) this.capEnd();
			this.emit("caps-changed");
		} else if (sub === "ACK") {
			for (const [nameRaw] of parseCaps(list)) {
				const disable = nameRaw[0] === "-";
				const name = disable ? nameRaw.slice(1) : nameRaw;
				this.caps.requested.delete(name);
				if (disable) this.caps.enabled.delete(name);
				else this.caps.enabled.add(name);
			}
			this.emit("caps-changed");
			this.afterCapAck();
		} else if (sub === "NAK") {
			for (const [name] of parseCaps(list)) this.caps.requested.delete(name);
			this.afterCapAck();
		} else if (sub === "DEL") {
			for (const [name] of parseCaps(list)) {
				this.caps.available.delete(name);
				this.caps.enabled.delete(name);
			}
			this.emit("caps-changed");
		}
	}

	pickCaps(names) {
		const out = [];
		for (const name of names) {
			if (this.caps.enabled.has(name)) continue;
			if (WANTED_CAPS.includes(name)) {
				if (name === "sasl" && (!this.opts.sasl?.account && !this.opts.clientCert)) continue;
				if (name === "sasl" && this.registered) continue;
				out.push(name);
			}
		}
		// Exactly one metadata flavour.
		if (!this.metadataCap) {
			const md = METADATA_CAPS.find((c) => this.caps.available.has(c));
			if (md) out.push(md);
			if (md === "draft/metadata" && this.caps.available.has("draft/metadata-notify-2")) out.push("draft/metadata-notify-2");
		}
		// Prefer the ratified chathistory over the draft.
		if (out.includes("chathistory") || this.caps.enabled.has("chathistory")) {
			const i = out.indexOf("draft/chathistory");
			if (i !== -1) out.splice(i, 1);
		}
		return out;
	}

	requestCaps(caps) {
		// Keep each CAP REQ line well under 512 bytes.
		let chunk = [];
		const flush = () => {
			if (!chunk.length) return;
			chunk.forEach((c) => this.caps.requested.add(c));
			this.raw("CAP", ["REQ", chunk.join(" ")]);
			chunk = [];
		};
		for (const c of caps) {
			if (chunk.join(" ").length + c.length > 400) flush();
			chunk.push(c);
		}
		flush();
	}

	afterCapAck() {
		if (this.registered) {
			// cap-notify after registration: newly enabled metadata needs setup. Not gated on other
			// outstanding requests: on a long-lived connection one that was never answered would
			// otherwise block this forever.
			if (this.metadataCap && !this.metadata.setupDone) this.setupMetadata({ publish: false });
			return;
		}
		if (this.caps.requested.size) return;
		if (this.metadataCap) {
			const info = parseCapTokens(this.caps.available.get(this.metadataCap));
			this.metadata.info = info;
			if ("before-connect" in info) this.setupMetadata();
		}
		if (this.has("sasl") && !this.saslState) {
			this.startSasl();
			return;
		}
		this.capEnd();
	}

	capEnd() {
		if (this.capEnded) return;
		this.capEnded = true;
		this.raw("CAP", ["END"]);
	}

	/** Subscribe to metadata keys and publish our own values. */
	/**
	 * `publish`: also SET our own values. Only when connecting: `opts.metadata` is what the network
	 * had when this connection was opened, so re-sending it later would undo changes made since.
	 */
	setupMetadata({ force = false, publish = true } = {}) {
		if (this.metadata.setupDone) return;
		this.metadata.setupDone = true;
		this.metadata.resync = 2;
		const cap = this.metadataCap || (force && METADATA_CAPS.find((c) => this.caps.available.has(c)));
		if (!cap) return;
		const info = parseCapTokens(this.caps.available.get(cap));
		this.metadata.info = info;
		// Every flavour gets SUB: UnrealIRCd sends nothing for keys nobody subscribed to, even with
		// notify-2 (its draft/metadata spells the limit "maxsub", the spec "max-subs").
		const max = parseInt(info["max-subs"] ?? info.maxsub, 10) || METADATA_KEYS.length;
		const keys = METADATA_KEYS.slice(0, max);
		// One SUB per line, a handful of keys at a time.
		for (let i = 0; i < keys.length; i += 5) this.raw("METADATA", ["*", "SUB", ...keys.slice(i, i + 5)]);
		if (!publish) return;
		for (const [k, v] of Object.entries(this.opts.metadata || {})) {
			if (v) this.raw("METADATA", ["*", "SET", k, v]);
		}
	}

	handleSts() {
		const v = this.caps.available.get("sts");
		if (v === undefined) return;
		const tok = parseCapTokens(v);
		if (!this.usingTls && tok.port) {
			// The reconnect happens inside the socket's close handler, where a port Node refuses throws
			// uncaught and takes the whole process (every user's connections) down
			const port = /^\d{1,5}$/.test(tok.port) ? Number(tok.port) : NaN;
			if (!(port >= 1 && port <= 65535)) {
				this.emit("notice-local", `Server advertises STS with an invalid port (${String(tok.port).slice(0, 20)}); ignoring it`);
				return;
			}
			this.emit("notice-local", `Server advertises STS; reconnecting with TLS on port ${port}`);
			this.stsReconnect = { port };
			this.emit("sts", { port, duration: null });
			this.socket.destroy();
		} else if (this.usingTls && tok.duration !== undefined) {
			const duration = parseInt(tok.duration, 10) || 0;
			this.emit("sts", { port: this.connectedPort ?? this.opts.port, duration });
		}
	}

	// ---------- SASL ----------

	startSasl() {
		const s = this.opts.sasl || {};
		const offered = this.caps.available.get("sasl");
		const offeredList = offered ? offered.split(",") : null;
		const mech = chooseMechanism(s.mechanism, offeredList, !!this.opts.clientCert);
		if (!mech) {
			this.emit("sasl", { success: false, reason: "No mutually supported SASL mechanism" });
			this.saslState = "failed";
			this.capEnd();
			return;
		}
		try {
			this.saslMech = createMechanism(mech, s.account || this.opts.nick, s.password || "");
		} catch (e) {
			this.saslState = "failed";
			this.emit("sasl", { success: false, reason: e.message });
			this.capEnd();
			return;
		}
		this.saslState = "started";
		this.saslBuffer = "";
		this.raw("AUTHENTICATE", [mech]);
	}

	handleAuthenticate(chunk) {
		if (!this.saslMech) return;
		if (chunk !== "+" ) this.saslBuffer += chunk;
		if (chunk.length === 400) return; // more to come
		const payload = this.saslBuffer;
		this.saslBuffer = "";
		try {
			const resp = this.saslMech.step(payload === "+" ? "" : payload);
			if (resp === null) return;
			for (const line of authenticateChunks(resp)) this.raw("AUTHENTICATE", [line]);
		} catch (e) {
			this.emit("sasl", { success: false, reason: e.message });
			this.raw("AUTHENTICATE", ["*"]);
		}
	}

	// ---------- ISUPPORT ----------

	handleIsupport(tokens) {
		for (const t of tokens) {
			if (t[0] === "-") {
				this.isupport.delete(t.slice(1).toUpperCase());
				continue;
			}
			const eq = t.indexOf("=");
			const key = (eq === -1 ? t : t.slice(0, eq)).toUpperCase();
			const val = eq === -1 ? "" : t.slice(eq + 1).replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
			this.isupport.set(key, val);
			if (key === "CASEMAPPING") this.casefold = makeCasefold(val);
			if (key === "CHANTYPES") this.chanTypes = val;
			if (key === "PREFIX") {
				const m = /^\(([^)]*)\)(.*)$/.exec(val);
				if (m) this.prefixModes = [...m[1]].map((mode, i) => ({ mode, symbol: m[2][i] }));
			}
		}
		this.emit("isupport");
	}

	isChannel(name) {
		return !!name && this.chanTypes.includes(name[0]);
	}

	/** Max bytes for message text so the relayed line fits in 512 bytes. */
	maxTextBytes(command, target, hostmaskLen = 0) {
		// :nick!user@host COMMAND target :text\r\n
		const overhead = 1 + (hostmaskLen || (this.nick?.length || 9) + 1 + 10 + 1 + 63) + 1 + command.length + 1 + Buffer.byteLength(target) + 2 + 2;
		return Math.max(64, 512 - overhead);
	}
}

export function parseCapTokens(value) {
	const out = {};
	if (!value) return out;
	for (const tok of value.split(",")) {
		if (!tok) continue;
		const eq = tok.indexOf("=");
		if (eq === -1) out[tok] = "";
		else out[tok.slice(0, eq)] = tok.slice(eq + 1);
	}
	return out;
}

/** Split text into chunks of at most maxBytes UTF-8 bytes, preferring word boundaries. */
export function splitText(text, maxBytes) {
	const out = [];
	let rest = text;
	while (Buffer.byteLength(rest) > maxBytes) {
		// Find the largest prefix that fits
		let lo = 0;
		let hi = rest.length;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (Buffer.byteLength(rest.slice(0, mid)) <= maxBytes) lo = mid;
			else hi = mid - 1;
		}
		let cut = lo;
		// don't split surrogate pairs
		if (cut > 0 && /[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
		const space = rest.lastIndexOf(" ", cut);
		if (space > cut * 0.6) cut = space;
		out.push(rest.slice(0, cut));
		rest = rest.slice(cut).replace(/^ /, "");
	}
	if (rest.length || !out.length) out.push(rest);
	return out;
}

export function randomId() {
	return crypto.randomBytes(9).toString("base64url");
}
