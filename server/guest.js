// Guest web chat: open the page, pick a nick, chat. No account, nothing
// kept: history lives in memory and goes when the guest leaves; no text logs, no uploads (unless
// allowed), no push. Served on its own port (config "guest": { "port": 5001, … }) so the account
// login stays where it is.
//
// Every guest reaches IRC with their own IP via WEBIRC (config "webirc": { "<irc host>": "<password>" }
// plus a matching webirc block in unrealircd.conf), so bans and shuns hit that guest, not Orivel.
import { parseServerList } from "./index.js";
import crypto from "node:crypto";
import { UserSession } from "./session.js";
import { MessageStore } from "./storage.js";

export const GUEST_DEFAULTS = {
	enabled: false,
	port: 5001,
	host: null, // default: same as the main listener
	channels: ["#chat"],
	maxPerIp: 3, // simultaneous guests from one IP
	maxTotal: 200,
	perIpPerHour: 20, // new guest sessions per IP per hour
	uploads: false,
	graceSeconds: 120, // keep the IRC connection this long after the last tab closes (reloads, flaky mobile)
	quitMessage: "Web chat closed",
	partMessage: "Leaving",
	keepPerConversation: 300, // messages a guest's browser can scroll back to, per channel/DM (memory only)
	maxHours: 12, // a guest session ends after this long (they can simply join again); 0 = no limit
	powBits: null, // "slow down" check on joining: proof-of-work difficulty in bits (null = 16 with HTTPS, 0 without)
	defaultNick: "Guest#####", // suggested nickname; each # becomes a random digit
	nickPattern: "^[A-Za-z\\[\\]\\\\`_^{|}][A-Za-z0-9\\[\\]\\\\`_^{|}-]{0,29}$",
	// IPv6: one person often holds a whole /48 (65,536 /64s), so sites get their own, looser limits.
	maxPerSite: 10, // simultaneous guests from one IPv6 /48
	perSitePerHour: 60, // new guest sessions per IPv6 /48 per hour
	maxConversations: 30, // channels + DMs one guest can have open
	maxTabs: 5, // browser tabs (WebSockets) per guest
	linkPreviews: false, // link previews and the media proxy for guests (Orivel fetches URLs on their behalf)
	avatars: true, // guests logged in to a registered nick can upload an avatar (kept for that account)
};

/** "ExampleChat#####" → "ExampleChat48213". */
export function makeGuestNick(template) {
	return String(template || "Guest#####").replace(/#/g, () => crypto.randomInt(10)).slice(0, 30);
}

export function guestConfig(config) {
	return { ...GUEST_DEFAULTS, ...(config.guest || {}) };
}

/**
 * Group addresses for per-connection limits: IPv4 as is, IPv6 by /64 (one home/connection gets a
 * whole /64), or by /48 with `bits` = 48 (one site). Other `bits` values round down to 16-bit groups.
 */
export function ipBucket(ip, bits = 64) {
	if (!ip || !ip.includes(":")) return ip;
	const addr = ip.split("%")[0];
	const [h, t] = addr.includes("::") ? addr.split("::") : [addr, null];
	const a = h ? h.split(":") : [];
	const b = t ? t.split(":") : [];
	const g = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
	const n = Math.max(1, Math.min(8, Math.floor(bits / 16)));
	return g.slice(0, n).map((x) => parseInt(x || "0", 16).toString(16)).join(":") + `::/${n * 16}`;
}

/** The IPv6 /48 a guest comes from, or null for IPv4. */
export function ipSite(ip) {
	return ip && ip.includes(":") ? ipBucket(ip, 48) : null;
}

/** Guests' history: memory only, and only the last N messages per conversation. */
export class GuestStore extends MessageStore {
	constructor(keep = 300) {
		super(":memory:");
		this.keep = keep;
		this.counts = new Map();
		this.trimStmt = this.db.prepare(
			`DELETE FROM messages WHERE uid=? AND net=? AND buf=? AND time < (SELECT time FROM messages WHERE uid=? AND net=? AND buf=? ORDER BY time DESC LIMIT 1 OFFSET ?)`,
		);
	}
	insert(uid, net, buf, msg) {
		const ok = super.insert(uid, net, buf, msg);
		const k = `${uid}\0${net}\0${buf}`;
		const n = (this.counts.get(k) || 0) + 1;
		this.counts.set(k, n);
		if (n % 50 === 0) this.trimStmt.run(uid, net, buf, uid, net, buf, this.keep - 1);
		return ok;
	}
	deleteUser(uid) {
		for (const k of this.counts.keys()) if (k.startsWith(uid + "\0")) this.counts.delete(k);
		return super.deleteUser(uid);
	}
	bytes() {
		const page = this.db.prepare("PRAGMA page_size").get().page_size;
		const count = this.db.prepare("PRAGMA page_count").get().page_count;
		return page * count;
	}
}

export class GuestSession extends UserSession {
	constructor(server, { nick, password, ip, channels }) {
		const g = guestConfig(server.config);
		const d = server.config.defaultNetwork || {};
		const id = "g" + crypto.randomBytes(6).toString("hex");
		const network = {
			id: "net",
			name: d.name || "Chat",
			host: d.host,
			port: d.port,
			tls: d.tls !== false,
			tlsServername: d.tlsServername || undefined,
			servers: parseServerList(Array.isArray(d.servers) ? d.servers : [], d.tls !== false),
			nick,
			altNick: nick + "_",
			// ident = the nickname (characters an ident can't contain dropped); the server may shorten it (USERLEN)
			username: nick.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 30) || "guest",
			realname: nick,
			// A copy: this list grows as the guest joins channels, and g.channels is the config's own array
			// (sharing it once made every later guest join whatever earlier guests had joined).
			autojoin: [...(channels?.length ? channels : g.channels)],
			autoconnect: true,
			...(password ? { sasl: { mechanism: "PLAIN", account: nick, password } } : {}),
		};
		super(server, `guest:${id}`, null, {
			store: (server.guestStore ||= new GuestStore(g.keepPerConversation)),
			data: { networks: [network], settings: { autoAway: false, migrated: { awayOff: true, awayCleared: true } }, tokens: [] },
		});
		this.guest = true;
		this.guestId = id;
		this.lastIp = ip;
		this.ipBucket = ipBucket(ip);
		this.ipSite = ipSite(ip);
		this.createdAt = Date.now();
		// Sessions don't live forever: after maxHours the guest is quit (they can just join again).
		this.armAgeTimer();
	}

	/** The session's time limit (maxHours, counted from when they joined). Re-armed on config reload.
	 *  0 means no limit: the session lasts while a tab is open (closing it still ends it after
	 *  graceSeconds). Timers can't wait longer than ~24 days, so longer limits are capped there. */
	armAgeTimer() {
		clearTimeout(this.ageTimer);
		this.ageTimer = undefined;
		const hours = Number(guestConfig(this.server.config).maxHours);
		if (!(hours > 0)) return;
		const left = Math.max(1000, (this.createdAt || Date.now()) + hours * 3600_000 - Date.now());
		this.ageTimer = setTimeout(() => this.server.endGuest(this, `Web chat session ended after ${hours} hours — you're welcome to join again`), Math.min(left, 2 ** 31 - 1));
		this.ageTimer.unref?.();
	}

	// Nothing about a guest is written to disk.
	save() {}
	loadHistory() {
		return [];
	}
	rewriteHistory() {}
	textLog() {}
	clearOldAutoAway() {}

	initPayload() {
		const p = super.initPayload();
		const g = guestConfig(this.server.config);
		// No link previews unless the admin allows them for guests (the page then doesn't ask for them).
		p.server = { ...p.server, uploads: !!(p.server.uploads && g.uploads), avatarUploads: g.avatars !== false, prefetch: !!(p.server.prefetch && g.linkPreviews), vapidPublicKey: null, calls: false, callsVideo: false, speechToText: false, guest: true };
		return p;
	}

	detach(ws) {
		super.detach(ws);
		if (this.sockets.size === 0 && !this.ended) { // endGuest closing the windows mustn't schedule another end
			clearTimeout(this.endTimer);
			this.endTimer = setTimeout(() => this.server.endGuest(this), guestConfig(this.server.config).graceSeconds * 1000);
			this.endTimer.unref?.();
		}
	}

	attach(ws, ip) {
		clearTimeout(this.endTimer);
		// Each tab gets everything the guest sees, so a script opening hundreds of them multiplies
		// the work. Extra tabs are told why and closed with 4003, which the page doesn't retry.
		const max = guestConfig(this.server.config).maxTabs;
		if (this.sockets.size >= max) {
			this.send(ws, { t: "notice", text: `Guest chat is already open in ${max} tabs — close one, then reload this page` });
			ws.close(4003, "too many tabs");
			return;
		}
		super.attach(ws, ip);
	}
}
