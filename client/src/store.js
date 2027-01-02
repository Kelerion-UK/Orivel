import { mergeRun } from "./lib/gaps.js";
import { onCallSignal } from "./lib/calls.js";
import { clampSidebar, SIDEBAR_MIN, SIDEBAR_MAX } from "./lib/sidebar-width.js";
import { t, setAppName, appName } from "./lib/i18n.js";
import { reactive, computed, watch, ref, markRaw } from "vue";
import { fold, textColors, setTextBackground, bindNickPrefs } from "./lib/format.js";
import { BUILTIN_THEMES, applyTheme, normalizeTheme } from "./lib/themes.js";
import { forgetAccount, dropPushSubscription } from "./lib/forget.js";
import { usePasskey } from "./lib/passkey.js";
import { parseIrcUrl } from "./lib/irc-url.js";
import { notifyMessage, playPing } from "./lib/notify.js";
import { sentCopy, resendPlan } from "./lib/pending.js";
import { withSelfProfile } from "./lib/self-profile.js";
import { Predictor } from "./lib/predict.js";
import wordsUrl from "./assets/words-en.txt?url";
import { layout, leaves, showInPane, openWindow, topWindow, pruneLayout, ensureTree, splitPane } from "./lib/layout.js";

const MAX_IN_MEMORY = 1500;
// eslint-disable-next-line no-undef
export const CLIENT_VERSION = typeof __ORIVEL_VERSION__ !== "undefined" ? __ORIVEL_VERSION__ : "dev";

export const DEFAULT_PREFS = {
	theme: "midnight",
	themeMode: "fixed", // fixed | auto
	lightTheme: "daylight",
	darkTheme: "midnight",
	customThemes: [],
	layout: "modern", // modern | classic | bubbles
	showAvatars: true,
	avatarShape: "circle", // circle | squircle | square
	timeFormat: "24",
	showSeconds: false,
	timestampsEveryLine: true,
	hoverReactions: true, // emoji buttons in the message hover toolbar
	mediaMaxMB: 10, // don't load images/video bigger than this until clicked (0 = up to the server's limit)
	mediaSize: "medium", // small | medium | large
	messageColors: "readable", // colours sent in messages: readable | exact | off
	showEvents: true,
	condenseEvents: true,
	linkPreviews: true,
	autoExpandMedia: true,
	nickColors: true,
	pulseUnread: true, // conversations with new messages pulse in the sidebar (Settings → Appearance → Unread)
	subtleCounts: false, // unread counts as plain grey numbers instead of filled badges
	language: "auto", // interface language: "auto" (the browser's) or a code from lib/i18n.js
	nickColorOverrides: {}, // folded nick -> "#rrggbb": your own pick for someone (right-click → Colour); yours only
	showDisplayNames: true,
	showTyping: true,
	callsFrom: "known", // who may ring you (voice calls): "known" (people you allowed from their right-click menu), "everyone" or "nobody"
	voiceMode: "link", // what a voice note becomes: "link" (the recording, as an audio link) or "text" (speech to text, where the server offers it)
	enterSends: true,
	phoneCaps: true, // the phone keyboard's own capital letters and autocorrect in the message box
	autocorrect: true, // "Did you mean …?" before sending a likely typo (commands, services, nicks, channels)
	nickButton: true, // phones: the @ button beside the message box. Per device: see DEVICE_PREFS
	predictive: "off", // word suggestions: "strip" (3 above the box), "inline" or "off". Per device: see DEVICE_PREFS
	emojiShortcodes: true,
	showMemberList: true,
	notifyDesktop: true,
	notifySound: true,
	sidebarWidth: 0, // the left panel's width in px (drag its edge); 0 = the default. Per device: see DEVICE_PREFS
	notifyPopup: false, // a small card bottom right for 3 s (who, where, why). Per device: see DEVICE_PREFS
	notifyDMs: true,
	friendPopup: true, // a brief card when a friend comes online (lib/friends.js)
	// right-click menus
	menuProfile: "auto", // auto | regular | chanop | ircop | custom
	menuItems: {}, // actionId -> bool overrides
	customActions: [], // [{ id, label, role, template, confirm }]
	ircdFamily: "auto",
};

// Per-device preferences: kept in this browser only, never synced to the account. A phone and a
// desktop want different things: word suggestions help with a touch keyboard, a real keyboard
// doesn't need them. Defaults depend on the device until it's set there.
const DEVICE_PREFS = ["predictive", "nickButton", "notifyDesktop", "notifySound", "notifyPopup", "sidebarWidth", "layoutMode", "uiScale"]; // per device: notifications are about this phone/computer
/** A touch-only device (phone, tablet): nothing that can hover, a finger to point with. */
export function isTouchDevice() {
	return typeof matchMedia !== "undefined" && matchMedia("(hover: none) and (pointer: coarse)").matches;
}
export { clampSidebar, SIDEBAR_MIN, SIDEBAR_MAX };
export function applySidebarWidth() {
	const w = clampSidebar(state.prefs.sidebarWidth);
	if (w) document.documentElement.style.setProperty("--sidebar-w", w + "px");
	else document.documentElement.style.removeProperty("--sidebar-w");
}

export function clampScale(v) {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? Math.min(1.2, Math.max(0.75, Math.round(n * 20) / 20)) : 1;
}

function loadDevicePrefs() {
	let saved = {};
	try {
		saved = JSON.parse(localStorage.getItem("orivel.devicePrefs") || "{}");
	} catch {}
	return {
		predictive: ["strip", "inline", "off"].includes(saved.predictive) ? saved.predictive : isTouchDevice() ? "strip" : "off",
		nickButton: saved.nickButton !== false,
		// Unset on this device: on, so the browser's permission decides, as before.
		notifyDesktop: typeof saved.notifyDesktop === "boolean" ? saved.notifyDesktop : true,
		// Sound on one device and not another (e.g. the desktop but not the phone). Covers its pushes too.
		notifySound: typeof saved.notifySound === "boolean" ? saved.notifySound : true,
		sidebarWidth: clampSidebar(saved.sidebarWidth),
		notifyPopup: typeof saved.notifyPopup === "boolean" ? saved.notifyPopup : false,
		// One conversation at a time, tiled panes or floating windows (when the server allows it)
		layoutMode: ["single", "tiled", "floating"].includes(saved.layoutMode) ? saved.layoutMode : "single",
		// Size of the whole interface on this device (text, spacing, avatars): 75%–120%
		uiScale: clampScale(saved.uiScale),
	};
}

function loadLocalPrefs() {
	try {
		return JSON.parse(localStorage.getItem("orivel.prefs") || "{}");
	} catch {
		return {};
	}
}

let pendingFocus = null; // { bufId, until }: a "switch to" that arrived before its window
export const state = reactive({
	auth: "unknown", // unknown | anonymous | authed
	networkOrder: [], // network ids, in the order the user arranged them
	drafts: {}, // bufId -> unsent text, shared with your other devices
	historyLock: null, // encrypted history: "locked" or "enrol" when this browser has no key yet
	inputHistory: [], // lines you've typed, {b: window id, t: text}, kept on the server like .bash_history; ↑/↓ per window
	pushDevices: [], // devices getting Web Push (Settings → Notifications)
	pushRemoved: [], // endpoints removed from another device's list: those don't re-subscribe on their own
	user: null,
	socket: "offline", // offline | connecting | online
	server: {},
	settings: {},
	prefs: { ...DEFAULT_PREFS, ...loadLocalPrefs(), ...loadDevicePrefs() },
	networks: {},
	buffers: {},
	members: {}, // bufId -> { foldedNick: modes }
	users: {}, // netId -> { foldedNick: userView }
	messages: {}, // bufId -> []
	hasMore: {},
	typing: {}, // bufId -> { nick: expiresAt }
	active: null,
	commands: {},
	whois: {},
	chanlist: {},
	raw: {}, // netId -> [{dir,line,time}]
	ui: {
		modal: null, // null | 'settings' | 'network' | 'switcher' | 'search' | 'chanlist' | 'netinfo' | 'notifylist' | 'profile'
		modalArg: null,
		sidebarOpen: false,
		jump: null, // { bufId, id }: a message its window should scroll to (MessageList)
		selectText: null, // { text }: a message opened to select part of it (Message menu → Select text)
		userCard: null, // {netId, nick, x, y}
		userMenu: null, // {netId, nick, bufId, x, y}
		chatMenu: null, // {bufId, x, y}: the conversation's own menu (lib/chatMenu.js)
		replyTo: null, // {bufId, msg}
		lightbox: null,
		lightboxAvatar: false,
		lightboxList: [], // the images in the pane it was opened from: [{ src, href, nick }]
		lightboxIndex: -1,
		lightboxNick: "", // who posted the image on show ("" if no message did, e.g. a topic link)
		toast: null,
		popups: [], // notification cards on show: {id, bufId, title, reason, text, avatar}
		updateAvailable: null, // server version, when newer than this page's code
	},
	gaps: {}, // bufId -> Set of message ids with unloaded messages just before them (lib/gaps.js)
	unreadMarker: {}, // bufId -> time of lastRead when the buffer was opened
	focused: typeof document !== "undefined" ? document.hasFocus() : true,
});

// ---------- socket ----------

let ws = null;
let reqSeq = 0;
const pendingReqs = new Map();
let reconnectDelay = 1000;

export function connectSocket() {
	if (ws && ws.readyState <= 1) return;
	state.socket = "connecting";
	const proto = location.protocol === "https:" ? "wss:" : "ws:";
	ws = new WebSocket(`${proto}//${location.host}/ws`);
	ws.onopen = () => {
		state.socket = "online";
		reconnectDelay = 1000;
		send({ t: "visibility", hidden: document.hidden, focused: document.hasFocus(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "" });
	};
	ws.onmessage = (ev) => {
		let m;
		try {
			m = JSON.parse(ev.data);
		} catch {
			return;
		}
		if (m.reqId && pendingReqs.has(m.reqId)) {
			pendingReqs.get(m.reqId)(m);
			pendingReqs.delete(m.reqId);
		}
		handlers[m.t]?.(m);
	};
	ws.onclose = lost;
}

function lost(ev) {
	state.socket = "offline";
	ws = null;
	if (ev.code === 4002) reconnectDelay = 200; // the server was hot-updated: come straight back
	if (ev.code === 4003) {
		state.socket = "refused"; // guest chat already open in too many tabs: the server said so, don't retry
		return;
	}
	if (state.auth !== "authed") return;
	// Back off whether the server answers (a proxy's 502) or not at all (Orivel itself down or restarting)
	const retry = () => {
		setTimeout(connectSocket, reconnectDelay);
		reconnectDelay = Math.min(reconnectDelay * 2, 20000);
	};
	fetch("/api/me").then((r) => {
		if (r.status === 401) {
			state.auth = "anonymous";
			return;
		}
		retry();
	}).catch(retry);
}

let probing = null;
/** Is the open socket still really connected? A phone that lost signal or switched networks can leave it
 *  looking open for minutes. No answer in time: drop it and reconnect now. */
export function checkSocket() {
	if (!ws) {
		if (state.auth === "authed" && state.socket === "offline") {
			reconnectDelay = 1000;
			connectSocket();
		}
		return Promise.resolve(false);
	}
	if (ws.readyState !== 1) return Promise.resolve(false);
	if (probing) return probing;
	const sock = ws;
	probing = request({ t: "ping" }, 5000).then((r) => {
		probing = null;
		if (r || ws !== sock) return !!r;
		sock.onclose = sock.onmessage = null;
		try {
			sock.close();
		} catch {}
		lost({ code: 1006 });
		return false;
	});
	return probing;
}

export function send(obj) {
	if (ws?.readyState === 1) ws.send(JSON.stringify(obj));
}

export function request(obj, timeout = 20000) {
	return new Promise((resolve) => {
		const reqId = "r" + ++reqSeq;
		pendingReqs.set(reqId, resolve);
		setTimeout(() => {
			if (pendingReqs.has(reqId)) {
				pendingReqs.delete(reqId);
				resolve(null);
			}
		}, timeout);
		send({ ...obj, reqId });
	});
}

// ---------- helpers ----------

export function netOf(bufId) {
	return bufId ? bufId.slice(0, bufId.indexOf("/")) : null;
}

export function getUser(netId, nick) {
	const u = state.users[netId]?.[fold(nick)] || null;
	const net = state.networks[netId];
	if (!net?.nick || fold(nick) !== fold(net.nick)) return u;
	return withSelfProfile(u, nick, net.config?.metadata, location.origin);
}

// When each known person was last mentioned by the server (not reactive): the sweep below forgets people
// who left every shared channel and haven't been seen for a day, so a tab open for months doesn't keep
// every nick it ever saw.
const userSeen = new Map(); // netId + "/" + folded nick -> time
function upsertUser(netId, u) {
	if (!u?.nick) return;
	userSeen.set(netId + "/" + fold(u.nick), Date.now());
	if (!state.users[netId]) state.users[netId] = {};
	state.users[netId][fold(u.nick)] = { ...(state.users[netId][fold(u.nick)] || {}), ...u };
}

function insertMessages(bufId, msgs, { prepend = false } = {}) {
	if (!state.messages[bufId]) state.messages[bufId] = [];
	const list = state.messages[bufId];
	const ids = new Set(list.map((m) => m.id));
	// Messages are never changed in place (an edit or reaction replaces the object), so Vue needn't track
	// inside them: up to 1,500 per window, kept for months, that tracking cost memory and time on every line.
	const fresh = msgs.filter((m) => !ids.has(m.id)).map((m) => markRaw(m));
	if (!fresh.length) return;
	learnFrom(fresh);
	if (prepend) list.unshift(...fresh);
	else list.push(...fresh);
	// History may arrive out of order; keep sorted by time
	if (prepend || fresh.some((m, i) => i > 0 && m.time < fresh[i - 1].time) || (list.length > fresh.length && fresh[0].time < list[list.length - fresh.length - 1]?.time)) {
		list.sort((a, b) => a.time - b.time);
	}
	if (list.length > MAX_IN_MEMORY && !prepend) list.splice(0, list.length - MAX_IN_MEMORY);
}

const handlers = {
	"call-signal"(m) {
		onCallSignal(m);
	},
	init(m) {
		// This browser's cached preferences belong to whoever signed in on it last. A different
		// account starts from the defaults (then its own synced settings), never someone else's.
		try {
			const owner = localStorage.getItem("orivel.prefsOwner");
			const me = String(m.user).startsWith("guest:") ? "guest" : m.user;
			if (owner !== me) {
				if (owner) {
					for (const k of Object.keys(state.prefs)) delete state.prefs[k];
					Object.assign(state.prefs, JSON.parse(JSON.stringify(DEFAULT_PREFS)), loadDevicePrefs());
					for (const k of ["orivel.prefs", "orivel.active", "orivel.reactionsDropped", "orivel.menuCollapsed"]) localStorage.removeItem(k);
					state.active = null;
				}
				localStorage.setItem("orivel.prefsOwner", me);
			}
		} catch {}
		state.user = m.user;
		state.server = m.server;
		setAppName(m.server?.name);
		// After an upgrade the tab reconnects automatically but is still running the old code.
		if (m.server?.version && m.server.version !== CLIENT_VERSION) {
			state.ui.updateAvailable = m.server.version;
			// Drafts are kept per conversation (sessionStorage), so reloading loses nothing. Only wait
			// while someone is actually typing; then reload as soon as they stop.
			// Never loop: reload at most once per server version (e.g. if a cached old bundle comes back).
			const already = sessionStorage.getItem("orivel.reloadedFor") === m.server.version;
			const reloadNow = () => {
				sessionStorage.setItem("orivel.reloadedFor", m.server.version);
				location.reload();
			};
			const box = document.querySelector(".composer textarea");
			const typing = () => box && document.activeElement === box && Date.now() - (state.lastKeyAt || 0) < 15000;
			if (already) {
				// keep the "Reload to use it" banner
			} else if (document.hidden || !typing()) reloadNow();
			else {
				const iv = setInterval(() => {
					if (!typing()) {
						clearInterval(iv);
						reloadNow();
					}
				}, 2000);
			}
		}
		state.settings = m.settings;
		state.commands = m.commands;
		state.inputHistory = (m.inputHistory || []).map((h) => (typeof h === "string" ? { b: null, t: h } : h));
		for (const h of state.inputHistory) predictor.learn(h.t, 2);
		const synced = m.settings.client || {};
		state.prefs = { ...DEFAULT_PREFS, ...loadLocalPrefs(), ...synced, ...loadDevicePrefs() };
		state.networks = Object.fromEntries(m.networks.map((n) => [n.id, n]));
		state.networkOrder = m.networks.map((n) => n.id);
		state.buffers = Object.fromEntries(m.buffers.map((b) => [b.id, b]));
		state.members = {};
		state.users = {};
		for (const [bufId, list] of Object.entries(m.members)) {
			const netId = netOf(bufId);
			state.members[bufId] = Object.fromEntries(list.map((u) => [fold(u.nick), u.modes]));
			for (const u of list) upsertUser(netId, u);
		}
		// Notify-list people (online/offline from MONITOR) we share no channel or DM with
		for (const [netId, list] of Object.entries(m.users || {})) for (const u of list) upsertUser(netId, u);
		const prevMessages = state.messages;
		state.messages = {};
		state.gaps = {};
		for (const [bufId, msgs] of Object.entries(m.messages)) {
			state.messages[bufId] = msgs;
			learnFrom(msgs);
			// keep pending sends across reconnects, unless the server got them: the backlog has the real copy
			const pend = (prevMessages[bufId] || []).filter((x) => x.pending && !sentCopy(msgs, x));
			if (pend.length) {
				// Send them again (the server ignores one it already has); too old by now, give up on it
				const { resend, expire } = resendPlan(pend, Date.now());
				state.messages[bufId].push(...pend.map((x) => (expire.includes(x) ? { ...x, pending: false, failed: true } : x)));
				for (const x of resend) {
					send(x.out);
					awaitConfirm(bufId, x.id);
				}
			}
			state.hasMore[bufId] = true;
		}
		state.pushDevices = m.pushDevices || [];
		state.pushRemoved = m.pushRemoved || [];
		import("./lib/push.js").then((p) => p.resyncPush()).catch(() => {});
		state.drafts = m.drafts || {};
		state.historyLock = m.historyLock || null; // "locked" / "enrol": encrypted history (account mode)
		const saved = localStorage.getItem("orivel.active");
		// Opened from a push notification: /#<conversation>
		const linked = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : null;
		if (linked && state.buffers[linked]) {
			state.active = linked;
			history.replaceState(null, "", location.pathname);
		} else if (!state.active || !state.buffers[state.active]) {
			// Guests land in their first channel, not the server window.
			const firstChan = state.guest && m.buffers.find((b) => b.type === "channel");
			state.active = firstChan ? firstChan.id : state.buffers[saved] ? saved : m.buffers[0]?.id || null;
		}
		if (!m.networks.length) openModal("network", { first: true });
		applyCurrentTheme();
		// Opened as the handler for an irc:// link (manifest protocol_handlers, or Settings → Behaviour)
		const irc = new URLSearchParams(location.search).get("irc");
		if (irc) {
			history.replaceState(null, "", location.pathname + location.hash);
			openIrcLink(irc, innerWidth / 2, innerHeight / 3);
		}
	},
	network(m) {
		state.networks[m.network.id] = m.network;
		if (!state.networkOrder.includes(m.network.id)) state.networkOrder.push(m.network.id);
	},
	"addon-data"(m) {
		const net = state.networks[m.netId];
		if (!net) return;
		const before = net.addons?.[m.name];
		net.addons = { ...net.addons, [m.name]: m.data ?? undefined };
		addonWatchers[m.name]?.(net, m.data, before);
	},
	"network-order"(m) {
		state.networkOrder = m.ids;
	},
	"network-remove"(m) {
		delete state.networks[m.netId];
		state.networkOrder = state.networkOrder.filter((id) => id !== m.netId);
		for (const id of Object.keys(state.buffers)) if (netOf(id) === m.netId) delete state.buffers[id];
		if (netOf(state.active) === m.netId) state.active = Object.keys(state.buffers)[0] || null;
	},
	buffer(m) {
		const prev = state.buffers[m.buffer.id];
		state.buffers[m.buffer.id] = m.buffer;
		if (pendingFocus?.bufId === m.buffer.id) {
			if (Date.now() < pendingFocus.until) setActive(m.buffer.id);
			pendingFocus = null;
		}
		if (!prev) state.hasMore[m.buffer.id] = true;
	},
	"buffer-remove"(m) {
		delete state.buffers[m.bufId];
		delete state.messages[m.bufId];
		delete state.gaps[m.bufId];
		if (state.active === m.bufId) {
			const sameNet = Object.values(state.buffers).find((b) => b.netId === netOf(m.bufId));
			state.active = sameNet?.id || Object.keys(state.buffers)[0] || null;
		}
	},
	"buffer-clear"(m) {
		state.messages[m.bufId] = [];
		state.hasMore[m.bufId] = false;
	},
	"buffer-rename"(m) {
		const b = m.buffer;
		state.buffers[b.id] = b;
		state.messages[b.id] = state.messages[m.oldId] || [];
		state.members[b.id] = state.members[m.oldId] || {};
		delete state.buffers[m.oldId];
		delete state.messages[m.oldId];
		state.gaps[b.id] = state.gaps[m.oldId];
		delete state.gaps[m.oldId];
		delete state.members[m.oldId];
		if (state.active === m.oldId) state.active = b.id;
	},
	msg(m) {
		const { bufId, msg } = m;
		const list = state.messages[bufId] || (state.messages[bufId] = []);
		// Replace an optimistic pending message
		let idx = -1;
		if (msg.tempId) idx = list.findIndex((x) => x.id === msg.tempId);
		if (idx === -1 && msg.self) idx = list.findIndex((x) => x.pending && x.text === msg.text);
		if (idx !== -1) {
			list.splice(idx, 1, msg);
			learnFrom([msg]);
		} else insertMessages(bufId, [msg]);
		const buf = state.buffers[bufId];
		// Invited to a channel: a popup with Join, not just a line in a window you may not be looking at
		if (buf && msg.type === "invite" && msg.highlight && !m.history && msg.extra?.channel) showInvitePopup(buf.netId, msg.nick, msg.extra.channel);
		if (buf && !msg.self && ["message", "action", "notice"].includes(msg.type)) {
			const visible = isOnScreen(bufId) && state.focused && !document.hidden;
			if (!visible && !m.history) {
				// Count it straight away so the sidebar shows "(n)" and pulses where it came from
				// (the server's own counts replace these whenever it sends them)
				buf.unread = (buf.unread || 0) + 1;
				if (msg.highlight) buf.highlights = (buf.highlights || 0) + 1;
				notifyMessage(buf, msg);
			}
			if (visible) scheduleMarkRead(bufId);
		}
		if (msg.self && state.typing[bufId]) delete state.typing[bufId][fold(msg.nick)];
	},
	msgs(m) {
		insertMessages(m.bufId, m.msgs);
	},
	"history-add"(m) {
		const b = m.bufId ?? null;
		if (state.inputHistory.findLast((h) => h.b === b)?.t !== m.text) state.inputHistory.push({ b, t: m.text });
		if (state.inputHistory.length > 3000) state.inputHistory.splice(0, state.inputHistory.length - 3000);
	},
	draft(m) {
		if (m.text) state.drafts[m.bufId] = m.text;
		else delete state.drafts[m.bufId];
	},
	"history-clear"() {
		state.inputHistory = [];
	},
	layouts(m) {
		// "layouts": "registered": a guest logged in (or out) of their NickServ account
		if (state.server) state.server.layouts = !!m.allowed;
	},
	"push-devices"(m) {
		state.pushDevices = Array.isArray(m.list) ? m.list : [];
	},
	"msg-hide"(m) {
		const gone = new Set(m.msgids);
		const list = state.messages[m.bufId];
		if (list) state.messages[m.bufId] = list.filter((x) => !gone.has(x.id));
	},
	"msg-update"(m) {
		const list = state.messages[m.bufId];
		if (!list) return;
		const i = list.findIndex((x) => x.id === m.msg.id);
		if (i !== -1) list.splice(i, 1, m.msg);
		reactionConfirmed(m.bufId, m.msg);
	},
	members(m) {
		const netId = m.netId;
		state.members[m.bufId] = Object.fromEntries(m.members.map((u) => [fold(u.nick), u.modes]));
		for (const u of m.members) upsertUser(netId, u);
	},
	member(m) {
		if (!state.members[m.bufId]) state.members[m.bufId] = {};
		state.members[m.bufId][fold(m.nick)] = m.modes || "";
		if (m.user) upsertUser(m.netId, m.user);
	},
	"member-remove"(m) {
		if (state.members[m.bufId]) delete state.members[m.bufId][fold(m.nick)];
	},
	user(m) {
		upsertUser(m.netId, m.user);
	},
	nick(m) {
		const from = fold(m.from);
		const to = fold(m.to);
		const users = state.users[m.netId];
		if (users?.[from]) {
			users[to] = { ...users[from], ...(m.user || {}), nick: m.to };
			delete users[from];
		}
		for (const [bufId, mem] of Object.entries(state.members)) {
			if (netOf(bufId) === m.netId && from in mem) {
				mem[to] = mem[from];
				delete mem[from];
			}
		}
	},
	typing(m) {
		if (!state.typing[m.bufId]) state.typing[m.bufId] = {};
		const key = fold(m.nick);
		if (m.state === "done") delete state.typing[m.bufId][key];
		else state.typing[m.bufId][key] = { nick: m.nick, state: m.state, until: Date.now() + (m.state === "active" ? 6000 : 30000) };
	},
	focus(m) {
		// The window may arrive just after this; switch as soon as it does
		if (state.buffers[m.bufId]) setActive(m.bufId);
		else pendingFocus = { bufId: m.bufId, until: Date.now() + 5000 };
	},
	settings(m) {
		state.settings = m.settings;
		const synced = m.settings.client || {};
		// Themes always come from the server (saved per theme, never overwritten wholesale).
		if (Array.isArray(synced.customThemes)) state.prefs.customThemes = synced.customThemes;
		// Other preferences: follow changes made on other devices, unless we have our own unsent change.
		if (!prefsTimer) {
			for (const [k, v] of Object.entries(synced)) if (k !== "customThemes" && k in DEFAULT_PREFS && !DEVICE_PREFS.includes(k)) state.prefs[k] = v;
		}
		try {
			localStorage.setItem("orivel.prefs", JSON.stringify(state.prefs));
		} catch {}
	},
	whois(m) {
		state.whois[m.netId + "/" + fold(m.whois.nick)] = { ...m.whois, fetchedAt: Date.now() };
	},
	chanlist(m) {
		state.chanlist[m.netId] = m.list;
	},
	notice(m) {
		toast(m.text);
	},
	error(m) {
		toast(m.error, "error");
	},
	raw(m) {
		const list = state.raw[m.netId] || (state.raw[m.netId] = []);
		list.push({ dir: m.dir, line: m.line, time: m.time });
		if (list.length > 2000) list.splice(0, list.length - 2000);
	},
};

// the avatar-sizing flag only applies to the image it was opened for
watch(
	() => state.ui.lightbox,
	(v) => {
		if (!v) {
			state.ui.lightboxAvatar = false;
			state.ui.lightboxList = [];
			state.ui.lightboxIndex = -1;
		}
	},
);

/** Open the media popup on one image. `el` is what was clicked: the popup can then step through
 *  every image in the same pane (elements marked data-lb-src), in message order. */
export function openMedia(src, href, el = null) {
	const root = el?.closest?.(".chat-wrap") || document;
	const els = [...root.querySelectorAll("[data-lb-src]")];
	state.ui.lightboxList = els.map((x) => ({ src: x.dataset.lbSrc, href: x.dataset.lbHref, nick: posterOf(x) }));
	state.ui.lightboxIndex = Math.max(0, els.indexOf(el));
	state.ui.lightboxAvatar = false;
	state.ui.lightboxHref = href;
	state.ui.lightboxNick = posterOf(el);
	state.ui.lightbox = src;
}
const posterOf = (el) => el?.closest?.(".msg[data-nick]")?.dataset.nick || "";

/** A link that points straight at an image file (by its path's extension). */
export function isImageUrl(url) {
	try {
		const u = new URL(url);
		return /^https?:$/.test(u.protocol) && /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(u.pathname);
	} catch {
		return false;
	}
}

/** Media popup: previous (-1) or next (+1) image in the pane it was opened from. */
export function lightboxStep(dir) {
	const list = state.ui.lightboxList;
	const i = state.ui.lightboxIndex + dir;
	if (!list.length || i < 0 || i >= list.length) return;
	state.ui.lightboxIndex = i;
	state.ui.lightboxHref = list[i].href;
	state.ui.lightboxNick = list[i].nick;
	state.ui.lightbox = list[i].src;
}

// Long-lived tabs: forget what's no longer needed (every 10 minutes)
const USER_KEEP_MS = 24 * 3600_000;
const WHOIS_KEEP_MS = 3600_000;
export function sweepStale(now = Date.now()) {
	for (const [netId, users] of Object.entries(state.users)) {
		const keep = new Set();
		for (const b of Object.values(state.buffers)) {
			if (b.netId !== netId) continue;
			if (b.type === "query") keep.add(fold(b.name));
			for (const k of Object.keys(state.members[b.id] || {})) keep.add(k);
		}
		const me = state.networks[netId]?.nick;
		if (me) keep.add(fold(me));
		for (const k of Object.keys(users)) {
			const key = netId + "/" + k;
			if (keep.has(k) || now - (userSeen.get(key) || 0) < USER_KEEP_MS) continue;
			delete users[k];
			userSeen.delete(key);
		}
	}
	const open = state.ui.userCard ? state.ui.userCard.netId + "/" + fold(state.ui.userCard.nick) : null;
	for (const [k, w] of Object.entries(state.whois)) if (k !== open && now - (w.fetchedAt || 0) > WHOIS_KEEP_MS) delete state.whois[k];
}
setInterval(sweepStale, 600_000);

// typing expiry
setInterval(() => {
	const now = Date.now();
	for (const map of Object.values(state.typing)) for (const [k, v] of Object.entries(map)) if (v.until < now) delete map[k];
}, 1000);

// ---------- actions ----------

export function sendText(bufId, text, replyTo) {
	const buf = state.buffers[bufId];
	if (!buf) return;
	const tempId = "t-" + Math.random().toString(36).slice(2);
	const net = state.networks[buf.netId];
	const isCommand = text.startsWith("/") && !text.startsWith("//");
	const isMe = /^\/me /i.test(text);
	if ((!isCommand || isMe) && buf.type !== "server") {
		const list = state.messages[bufId] || (state.messages[bufId] = []);
		list.push({
			id: tempId,
			time: Date.now(),
			type: isMe ? "action" : "message",
			nick: net?.nick,
			text: isMe ? text.slice(4) : text.startsWith("//") ? text.slice(1) : text,
			self: true,
			pending: true,
			replyTo: replyTo || undefined,
			out: { t: "send", netId: buf.netId, bufId, text, tempId, replyTo },
		});
		send(list.at(-1).out);
		awaitConfirm(bufId, tempId);
		return;
	}
	if (text.trim() === "/clear") {
		state.messages[bufId] = [];
		return;
	}
	send({ t: "send", netId: buf.netId, bufId, text, tempId, replyTo });
}

// The list now on screen: a reconnect in between replaces it and carries the pending copy over
function findPending(bufId, tempId) {
	const list = state.messages[bufId] || [];
	const i = list.findIndex((m) => m.id === tempId && m.pending);
	return i === -1 ? null : { list, i };
}

function markFailed(bufId, tempId) {
	const p = findPending(bufId, tempId);
	if (p) p.list.splice(p.i, 1, { ...p.list[p.i], pending: false, failed: true });
}

/** Not confirmed within 15 s: while offline it waits for the reconnect, which sends it again. Online, ask the
 *  server whether the connection is alive; if not, that reconnects too. Only a live connection that still
 *  hasn't confirmed it means it really didn't go. */
function awaitConfirm(bufId, tempId) {
	setTimeout(async () => {
		if (!findPending(bufId, tempId) || state.socket !== "online") return;
		if (await checkSocket()) markFailed(bufId, tempId);
	}, 15000);
}

let markTimers = {};
export function scheduleMarkRead(bufId) {
	clearTimeout(markTimers[bufId]);
	markTimers[bufId] = setTimeout(() => markRead(bufId), 400);
}

/**
 * You're looking at this conversation: it's read up to now. Works even before its messages have
 * loaded (that used to leave the badge stuck until you clicked away and back).
 */
export function markRead(bufId) {
	const buf = state.buffers[bufId];
	if (!buf) return;
	const last = (state.messages[bufId] || []).filter((m) => !m.pending).at(-1);
	const newer = last && last.time > (buf.lastRead || 0);
	if (!newer && !buf.unread && !buf.highlights) return; // nothing to do
	buf.unread = 0;
	buf.highlights = 0;
	if (last) buf.lastRead = Math.max(buf.lastRead || 0, last.time);
	send({ t: "markread", netId: buf.netId, bufId, time: Math.max(last?.time || 0, Date.now()) });
}

/** The open conversations count as read when you're actually looking at Orivel. */
export function markActiveRead() {
	if (!state.focused || document.hidden) return;
	for (const id of visibleBuffers.value) markRead(id);
}

// ---------- layouts: single, tiled, floating ----------

export const narrowScreen = ref(typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches);
if (typeof matchMedia === "function") matchMedia("(max-width: 760px)").addEventListener?.("change", (e) => (narrowScreen.value = e.matches));

/** The layout in use: phones and servers without "layouts": true always get one conversation at a time. */
export const layoutMode = computed(() => {
	const m = state.prefs.layoutMode;
	return state.server?.layouts && !narrowScreen.value && (m === "tiled" || m === "floating") ? m : "single";
});

/** Conversations on screen now: the open one, every pane, or every window that isn't minimised. */
export const visibleBuffers = computed(() => {
	const mode = layoutMode.value;
	const ids = mode === "tiled" ? leaves(layout.tree).map((l) => l.bufId) : mode === "floating" ? layout.wins.filter((w) => !w.min).map((w) => w.bufId) : [state.active];
	return ids.filter((id) => id && state.buffers[id]);
});
const isOnScreen = (bufId) => visibleBuffers.value.includes(bufId);

/** Click inside a pane or window: make it the current one without resetting anything in it. */
export function focusBuffer(bufId) {
	if (state.active !== bufId) setActive(bufId);
	else if (layoutMode.value === "floating") openWindow(bufId, null);
}

/** Right-click → Open beside / below (tiled), or in its own window (floating). */
export function openBeside(bufId, side = "right") {
	if (layoutMode.value === "tiled") {
		ensureTree(state.active);
		const f = leaves(layout.tree).find((l) => l.id === layout.focus);
		if (f) splitPane(f.id, side, bufId);
	}
	setActive(bufId);
}

/** The split buttons in a pane's title bar: an empty pane beside it, filled by the next conversation you pick. */
export function splitEmpty(leafId, side) {
	splitPane(leafId, side, "");
}

/** Start a layout from what's open (first switch to tiled or floating). */
export function initLayout() {
	if (layoutMode.value === "tiled") ensureTree(state.active);
	if (layoutMode.value === "floating" && !layout.wins.length && state.active) openWindow(state.active, null);
	if (layoutMode.value === "floating" && layout.wins.length && !layout.wins.some((w) => w.bufId === state.active)) {
		const top = topWindow();
		if (top) state.active = top.bufId;
	}
}

export function setActive(bufId) {
	if (!state.buffers[bufId]) return;
	// "new messages" line, unless it was already on screen
	if (state.active !== bufId && !isOnScreen(bufId)) state.unreadMarker[bufId] = state.buffers[bufId].lastRead;
	if (layoutMode.value === "tiled") showInPane(bufId);
	else if (layoutMode.value === "floating") openWindow(bufId, null);
	state.active = bufId;
	state.ui.sidebarOpen = false;
	state.ui.membersOpen = false;
	state.ui.replyTo = null;
	localStorage.setItem("orivel.active", bufId);
	// Opening it (or clicking the one that's already open) clears its count and pulse straight away
	if (document.hasFocus?.() !== false) state.focused = true;
	markActiveRead();
}

export async function loadOlder(bufId) {
	const buf = state.buffers[bufId];
	const list = state.messages[bufId] || [];
	if (!buf || state.hasMore[bufId] === false) return 0;
	const before = list.find((m) => !m.pending)?.time || Date.now();
	const res = await request({ t: "history", netId: buf.netId, bufId, before });
	if (!res) return 0;
	const before_n = (state.messages[bufId] || []).length;
	insertMessages(bufId, res.messages, { prepend: true });
	const added = (state.messages[bufId] || []).length - before_n;
	if (!added) state.hasMore[bufId] = false;
	return added;
}

export function openQuery(netId, nick) {
	const existing = Object.values(state.buffers).find((b) => b.netId === netId && fold(b.name) === fold(nick));
	if (existing) return setActive(existing.id);
	request({ t: "open", netId, name: nick }).then((r) => r?.bufId && setActive(r.bufId));
}

// Add-ons that act on their own data changing (they import this file, so they sign up here): fn(net, data, before)
const addonWatchers = {};
export function onAddonData(name, fn) {
	addonWatchers[name] = fn;
}

export function showInvitePopup(netId, nick, channel) {
	const list = state.ui.popups;
	if (list.some((p) => p.invite?.netId === netId && p.invite.channel.toLowerCase() === String(channel).toLowerCase())) return;
	const id = "inv-" + Date.now() + Math.random();
	list.push({ id, invite: { netId, channel: String(channel) }, title: String(nick || ""), reason: "Invitation", text: t("{nick} invited you to {channel}", { nick, channel }) });
	while (list.length > 4) list.shift();
	if (state.prefs.notifySound) playPing();
	setTimeout(() => {
		const i = list.findIndex((p) => p.id === id);
		if (i !== -1) list.splice(i, 1);
	}, 60_000); // longer than a message popup: it asks something
}

export function joinChannel(netId, name) {
	const existing = Object.values(state.buffers).find((b) => b.netId === netId && fold(b.name) === fold(name));
	const net = state.networks[netId];
	const server = Object.values(state.buffers).find((b) => b.netId === netId && b.type === "server");
	if (existing?.joined) return setActive(existing.id);
	send({ t: "send", netId, bufId: server?.id, text: "/join " + name });
	const stop = watch(
		() => Object.values(state.buffers).find((b) => b.netId === netId && fold(b.name) === fold(name)),
		(b) => {
			if (b) {
				setActive(b.id);
				stop();
			}
		},
		{ immediate: true },
	);
	setTimeout(stop, 10000);
	return net;
}

/** The full user menu. `extra`: a first section of other actions, e.g. for the conversation itself. */
export function openUserMenu(e, netId, nick, bufId = state.active, extra = null, hint = null) {
	e.preventDefault();
	e.stopPropagation();
	state.ui.userCard = null;
	state.ui.chatMenu = null;
	state.ui.userMenu = { netId, nick, bufId, x: e.clientX, y: e.clientY, extra, hint };
}

/**
 * Right-click on a conversation (its messages or header). Leaves alone anything with a menu of its
 * own: nicks, links, pictures, form fields, selected text (so Copy still works).
 */
export function openChatMenu(e, bufId) {
	if (e.defaultPrevented || e.target.closest?.("a, img, video, audio, input, textarea, button, .msg-actions")) return;
	// On a touch screen, press-and-hold on a message is that message's menu
	if ((e.pointerType === "touch" || matchMedia("(pointer: coarse)").matches) && e.target.closest?.(".msg")) return;
	const sel = getSelection();
	if (sel && !sel.isCollapsed && sel.containsNode(e.target, true)) return;
	e.preventDefault();
	state.ui.userCard = null;
	state.ui.userMenu = null;
	state.ui.chatMenu = { bufId, x: e.clientX, y: e.clientY };
}

// ---- "replying to…" when the message replied to isn't loaded in the window ----
// Asked once per message: the server looks in this user's history, then (in a channel) the IRC server's.
state.replyLookups = {}; // `${bufId}|${msgid}` -> { loading } | { msg } | { none }
export function lookupReply(bufId, msgid) {
	const key = bufId + "|" + msgid;
	if (state.replyLookups[key]) return;
	if (Object.keys(state.replyLookups).length > 300) state.replyLookups = {}; // tabs stay open for months
	const buf = state.buffers[bufId];
	if (!buf) return;
	state.replyLookups[key] = { loading: true };
	request({ t: "reply-lookup", netId: buf.netId, bufId, msgid }, 15000).then((r) => {
		state.replyLookups[key] = r?.msg ? { msg: r.msg } : { none: true };
	});
}
/** Load the messages around one from this user's history into the window (as search results do). */
export async function loadContext(bufId, msg) {
	const buf = state.buffers[bufId];
	if (!buf) return;
	// Nothing here yet (a conversation just opened): the newest lines first, so the gap before them can be marked
	if (!state.messages[bufId]?.some((m) => !m.pending)) {
		const latest = await request({ t: "context", netId: buf.netId, bufId, dir: "before", time: Date.now() + 86_400_000 });
		if (latest?.messages?.length && state.buffers[bufId]) addRun(bufId, state.messages[bufId] || [], latest, { end: true });
	}
	const res = await request({ t: "context", netId: buf.netId, bufId, time: msg.time });
	if (!res?.messages?.length || !state.buffers[bufId]) return;
	let list = state.messages[bufId] || [];
	// A full window drops its oldest lines when a new one comes: that would be the ones you've just jumped to
	const ids = new Set(list.map((m) => m.id));
	if (list.length > MAX_IN_MEMORY - 500 && !res.messages.some((m) => ids.has(m.id))) list = list.slice(500 - MAX_IN_MEMORY);
	addRun(bufId, list, res);
}
function addRun(bufId, list, res, joined = {}) {
	const gaps = new Set(state.gaps[bufId]);
	learnFrom(res.messages);
	state.messages[bufId] = mergeRun(list, res.messages.map((m) => markRaw(m)), gaps, { start: res.start || joined.start, end: res.end || joined.end });
	state.gaps[bufId] = gaps;
}

/** Fill in what a jump left out before message `id`: on from the older side ("after") or back from the newer one ("before").
 *  `ready` is called just before the messages go in. */
export async function fillGap(bufId, id, dir, ready) {
	const buf = state.buffers[bufId];
	const at = (state.messages[bufId] || []).findIndex((m) => m.id === id);
	if (!buf || at < 1) return;
	const time = state.messages[bufId][dir === "before" ? at : at - 1].time;
	const ask = (time) => request({ t: "context", netId: buf.netId, bufId, dir, time });
	let res = await ask(time);
	const known = () => new Set((state.messages[bufId] || []).map((m) => m.id));
	// A hundred lines or more in that one moment, all here already: on to the next
	if (res?.messages?.length && !res.start && !res.end && res.messages.every((m) => known().has(m.id))) res = await ask(dir === "before" ? time - 1 : time + 1);
	if (!res?.messages || !state.buffers[bufId] || !known().has(id)) return;
	ready?.();
	if (!res.messages.length) return void state.gaps[bufId]?.delete(id);
	addRun(bufId, state.messages[bufId], res, dir === "before" ? { end: true } : { start: true });
}

/** Open a conversation at one of its messages, wherever in the history it is. */
export async function jumpToMessage({ netId, bufId, buffer, msg }) {
	if (!state.buffers[bufId]) {
		// A direct message conversation that has been closed since: open it again
		if (!buffer || /^[#&*]/.test(buffer) || !state.networks[netId]) return;
		bufId = (await request({ t: "open", netId, name: buffer }))?.bufId;
		if (!state.buffers[bufId]) return;
	}
	setActive(bufId);
	await loadContext(bufId, msg);
	state.ui.jump = { bufId, id: msg.id };
}

// ---- reactions: detect servers that silently drop them ----
// Some servers (e.g. UnrealIRCd without the third/react module) strip +draft/react,
// so a reaction is never echoed back. If that happens, say why and stop offering them there.
const pendingReacts = new Map(); // key -> timer
function loadBrokenReacts() {
	try {
		return JSON.parse(localStorage.getItem("orivel.reactionsDropped") || "{}");
	} catch {
		return {};
	}
}
state.reactionsDropped = loadBrokenReacts(); // netId -> true

export function sendReaction(bufId, msgid, emoji, remove = false) {
	const buf = state.buffers[bufId];
	if (!buf) return;
	send({ t: "react", netId: buf.netId, bufId, msgid, emoji, remove });
	const net = state.networks[buf.netId];
	if (remove || !(net?.caps || []).includes("echo-message")) return;
	const key = `${bufId}|${msgid}|${emoji}`;
	clearTimeout(pendingReacts.get(key));
	pendingReacts.set(
		key,
		setTimeout(() => {
			pendingReacts.delete(key);
			if (state.reactionsDropped[buf.netId]) return;
			state.reactionsDropped = { ...state.reactionsDropped, [buf.netId]: true };
			try {
				localStorage.setItem("orivel.reactionsDropped", JSON.stringify(state.reactionsDropped));
			} catch {}
			const unreal = /unreal/i.test(net?.ircd || "");
			toast(
				t("{network} didn't pass your reaction on, so reactions are turned off there.", { network: net?.name || t("This server") }) +
					" " +
					(unreal ? t("UnrealIRCd needs the third/react module for reactions.") : t("The server needs to allow the +draft/react tag.")),
				"error",
			);
		}, 6000),
	);
}
/** Called when a message update arrives: our reaction made it through. */
function reactionConfirmed(bufId, msg) {
	const me = state.networks[state.buffers[bufId]?.netId]?.nick;
	for (const [emoji, nicks] of Object.entries(msg.reactions || {})) {
		if (!nicks.some((n) => fold(n) === fold(me))) continue;
		const key = `${bufId}|${msg.id}|${emoji}`;
		if (pendingReacts.has(key)) {
			clearTimeout(pendingReacts.get(key));
			pendingReacts.delete(key);
		}
	}
}
export function resetReactionCheck(netId) {
	const next = { ...state.reactionsDropped };
	delete next[netId];
	state.reactionsDropped = next;
	try {
		localStorage.setItem("orivel.reactionsDropped", JSON.stringify(next));
	} catch {}
}

// ---- hover profile cards (member list only) ----
let hoverOpenTimer = null;
let hoverCloseTimer = null;
/** Show a card after a short dwell, anchored beside the hovered element. */
export function hoverCard(netId, nick, rect) {
	clearTimeout(hoverCloseTimer);
	clearTimeout(hoverOpenTimer);
	const current = state.ui.userCard;
	if (current && !current.hover) return; // a clicked (pinned) card is open: leave it alone
	if (state.ui.userMenu || state.ui.chatMenu || state.ui.modal || state.ui.lightbox) return;
	hoverOpenTimer = setTimeout(
		() => {
			state.ui.userCard = { netId, nick, hover: true, x: rect.left - 320 - 10, y: rect.top - 8 };
		},
		current?.hover ? 120 : 450,
	);
}
export function hoverCardLeave() {
	clearTimeout(hoverOpenTimer);
	clearTimeout(hoverCloseTimer);
	hoverCloseTimer = setTimeout(() => {
		if (state.ui.userCard?.hover) state.ui.userCard = null;
	}, 250);
}
export function hoverCardKeep() {
	clearTimeout(hoverCloseTimer);
}

const draftTimers = {};
/** Keep what's typed but not sent, and (after a pause) hand it to your other devices. */
export function setDraft(bufId, text) {
	if ((state.drafts[bufId] || "") === text) return;
	if (text) state.drafts[bufId] = text;
	else delete state.drafts[bufId];
	clearTimeout(draftTimers[bufId]);
	draftTimers[bufId] = setTimeout(() => send({ t: "draft", bufId, text }), text ? 800 : 0);
}

export function openIrcLink(href, x, y) {
	const u = parseIrcUrl(href);
	if (!u) return toast(t("That isn't a link this app understands"), "error");
	const net = Object.values(state.networks).find((n) => String(n.config?.host || "").toLowerCase() === u.host) || (state.guest && state.server.defaultNetwork?.host?.toLowerCase() === u.host ? Object.values(state.networks)[0] : null);
	if (net) {
		if (u.channel) state.ui.chanPrompt = { netId: net.id, name: u.channel, x, y };
		else if (u.nick) openQuery(net.id, u.nick);
		return;
	}
	if (state.guest || state.server.lockNetwork) return toast(t("That link is for another IRC server, which can't be added here"), "error");
	// Only fills in the form: nothing connects until you press Save
	openModal("network", { preset: { name: u.host, host: u.host, port: u.port, tls: u.tls, autojoin: u.channel ? [u.channel] : [] } });
}

export function openModal(name, arg = null) {
	state.ui.modal = name;
	state.ui.modalArg = arg;
}
export function closeModal() {
	state.ui.modal = null;
	state.ui.modalArg = null;
}

export function toast(text, kind = "info") {
	state.ui.toast = { text, kind, id: Date.now() };
	setTimeout(() => {
		if (state.ui.toast?.text === text) state.ui.toast = null;
	}, 3500);
}

// ---------- prefs & themes ----------

bindNickPrefs(() => state.prefs);

/** Your colour for someone's name (or your own), shown only to you. null goes back to the default. */
export function setNickColor(nick, color) {
	const map = { ...(state.prefs.nickColorOverrides || {}) };
	if (color && /^#[0-9a-f]{6}$/i.test(color)) map[fold(nick)] = color.toLowerCase();
	else delete map[fold(nick)];
	state.prefs.nickColorOverrides = map;
	savePrefs();
}

let prefsTimer;
export function savePrefs() {
	try {
		localStorage.setItem("orivel.prefs", JSON.stringify(state.prefs));
		localStorage.setItem("orivel.devicePrefs", JSON.stringify(Object.fromEntries(DEVICE_PREFS.map((k) => [k, state.prefs[k]]))));
	} catch {}
	clearTimeout(prefsTimer);
	prefsTimer = setTimeout(() => {
		prefsTimer = null;
		const { customThemes, ...rest } = JSON.parse(JSON.stringify(state.prefs));
		void customThemes; // themes are saved individually (saveThemeToAccount)
		for (const k of DEVICE_PREFS) delete rest[k]; // this device only
		send({ t: "settings", settings: { client: rest } });
	}, 800);
}

/** Save (create or update) a custom theme on the user's account — available on every device. */
export async function saveThemeToAccount(theme) {
	const list = state.prefs.customThemes || [];
	const i = list.findIndex((x) => x.id === theme.id);
	state.prefs.customThemes = i === -1 ? [...list, theme] : list.map((x) => (x.id === theme.id ? theme : x));
	const r = await request({ t: "theme-save", theme });
	if (r?.t === "error") {
		toast(r.error, "error");
		return false;
	}
	return true;
}
export function deleteThemeFromAccount(id) {
	state.prefs.customThemes = (state.prefs.customThemes || []).filter((x) => x.id !== id);
	send({ t: "theme-delete", id });
}

export function allThemes() {
	return [...BUILTIN_THEMES, ...(state.prefs.customThemes || []).map(normalizeTheme)];
}

export function findTheme(id) {
	return allThemes().find((t) => t.id === id) || BUILTIN_THEMES[0];
}

const darkQuery = typeof matchMedia !== "undefined" ? matchMedia("(prefers-color-scheme: dark)") : null;

export function currentThemeId() {
	if (state.prefs.themeMode === "auto") return darkQuery?.matches === false ? state.prefs.lightTheme : state.prefs.darkTheme;
	return state.prefs.theme;
}

export let previewTheme = reactive({ theme: null });

export function applyCurrentTheme() {
	const t = previewTheme.theme || findTheme(currentThemeId());
	applyTheme(t, { allowCustomCSS: state.server.allowCustomCSS !== false });
	document.documentElement.dataset.layout = state.prefs.layout;
	document.documentElement.style.setProperty("--ui-scale", String(clampScale(state.prefs.uiScale)));
	applySidebarWidth();
	document.documentElement.dataset.avatar = state.prefs.avatarShape;
	document.documentElement.dataset.pulse = state.prefs.pulseUnread === false ? "off" : "on";
	document.documentElement.dataset.counts = state.prefs.subtleCounts ? "subtle" : "badge";
	document.documentElement.dataset.mediaSize = state.prefs.mediaSize || "medium";
	textColors.mode = state.prefs.messageColors || "readable";
	setTextBackground(getComputedStyle(document.documentElement).getPropertyValue("--bg"));
	document.documentElement.dataset.timestamps = state.prefs.timestampsEveryLine === false ? "hover" : "always";
}

darkQuery?.addEventListener?.("change", () => applyCurrentTheme());
watch(
	() => [state.prefs.theme, state.prefs.themeMode, state.prefs.lightTheme, state.prefs.darkTheme, state.prefs.layout, state.prefs.avatarShape, state.prefs.timestampsEveryLine, state.prefs.mediaSize, state.prefs.messageColors, state.prefs.uiScale, state.prefs.pulseUnread, state.prefs.subtleCounts, state.prefs.customThemes, previewTheme.theme],
	() => applyCurrentTheme(),
	{ deep: true },
);

// ---------- auth ----------

export async function checkAuth() {
	try {
		const r = await fetch("/api/me");
		const j = await r.clone().json().catch(() => ({}));
		// The guest port (public web chat): no accounts, just a nick.
		state.title = j.title || null;
		setAppName(j.name);
		state.guest = j.guest ? { network: j.network, title: j.title, channels: j.channels || [], defaultNick: j.defaultNick || "" } : null;
		if (r.ok) {
			state.auth = "authed";
			connectSocket();
		} else state.auth = "anonymous";
	} catch {
		state.auth = "anonymous";
	}
}

/** The guest join "slow down" check: find a nonce whose SHA-256 starts with `bits` zero bits. */
async function solveChallenge({ challenge, bits }) {
	if (!bits) return null;
	if (!crypto?.subtle) throw new Error(t("This page needs HTTPS"));
	const enc = new TextEncoder();
	const ok = (buf) => {
		const h = new Uint8Array(buf);
		for (let i = 0; i < bits; i++) if (h[i >> 3] & (0x80 >> (i & 7))) return false;
		return true;
	};
	for (let base = 0; base < 1 << 26; base += 256) {
		const batch = await Promise.all(Array.from({ length: 256 }, (_, i) => crypto.subtle.digest("SHA-256", enc.encode(`${challenge}:${base + i}`))));
		const hit = batch.findIndex(ok);
		if (hit !== -1) return { challenge, nonce: String(base + hit) };
	}
	throw new Error(t("Couldn't complete the browser check"));
}

export async function guestJoin(nick, channels, password) {
	const ch = await fetch("/api/guest/challenge").then((r) => r.json()).catch(() => ({ bits: 0 }));
	const pow = await solveChallenge(ch);
	const r = await fetch("/api/guest", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ nick, channels, password: password || undefined, pow }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || t("Couldn't join"));
	await checkAuth();
}

export async function login(username, password, code) {
	const r = await fetch("/api/login", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ username, password, code }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw Object.assign(new Error(j.error || t("Login failed")), { need: j.need });
	signedIn();
}

export async function passkeySignIn() {
	const post = async (url, body) => {
		const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error || t("Login failed"));
		return j;
	};
	const options = await post("/api/passkey/options");
	await post("/api/passkey/login", await usePasskey(options));
	signedIn();
}

function signedIn() {
	state.auth = "authed";
	connectSocket();
}

export async function logout() {
	await fetch("/api/logout", { method: "POST" });
	state.auth = "anonymous";
	ws?.close();
	// Start the next sign-in (maybe another account) from a clean page: nothing of this
	// account's conversations, settings or drafts stays in memory.
	try {
		sessionStorage.clear();
	} catch {}
	forgetAccount();
	await dropPushSubscription();
	location.reload();
}

/** Download / save an image from chat (into the chosen save folder, if any). */
export async function downloadMedia(src, original) {
	const { saveMedia } = await import("./lib/download.js");
	try {
		const r = await saveMedia(src, original || src);
		toast(r.folder ? t("Saved to {folder}/{file}", { folder: r.folder, file: r.name }) : t("Downloading {file}", { file: r.name }));
	} catch (e) {
		toast(e.message || t("Couldn't save it"), "error");
	}
}

/** An avatar for one network (POST /api/avatar): also works for guests logged in to a registered nick. */
export async function uploadAvatarFile(file, netId) {
	const r = await fetch("/api/avatar?net=" + encodeURIComponent(netId || ""), { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || t("Upload failed"));
	return j;
}

/** Speech to text: the recording goes to the server, the words come back; the audio itself is not kept. */
export async function transcribeFile(file) {
	const r = await fetch("/api/transcribe", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || t("Couldn't turn that into text"));
	return j.text || "";
}

export async function uploadFile(file) {
	const r = await fetch("/api/upload", {
		method: "POST",
		headers: { "X-Filename": encodeURIComponent(file.name || "paste.png"), "Content-Type": file.type || "application/octet-stream" },
		body: file,
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || t("Upload failed"));
	return j;
}

// ---------- who may ring you ----------
// Settings → "Voice calls" → people I allow; added from a person's right-click menu ("Allow to call me").
export function callAllowed(netId, nick) {
	return (state.settings.callAllow || []).some((e) => e.net === netId && fold(e.nick) === fold(nick));
}
export function setCallAllowed(netId, nick, on) {
	const rest = (state.settings.callAllow || []).filter((e) => !(e.net === netId && fold(e.nick) === fold(nick)));
	send({ t: "settings", settings: { callAllow: on ? [...rest, { net: netId, nick }] : rest } });
}

// ---------- DMs you've taken part in ----------
// You've written in this conversation (in the history loaded here), or they're on your notify list.
// One computed per conversation, shared by all its messages.
const trustCache = new Map();
export function trustedDM(buf) {
	let c = trustCache.get(buf.id);
	if (!c) {
		c = computed(() => (state.messages[buf.id] || []).some((m) => m.self) || (state.networks[buf.netId]?.config?.notify || []).some((n) => fold(n) === fold(buf.name)));
		trustCache.set(buf.id, c);
	}
	return c.value;
}

// ---------- predictive text ----------
// One model for the whole page, fed by every message this browser sees and your typing history
// (see lib/predict.js). Memory only: it's rebuilt on each load, nothing is stored.
export const predictor = new Predictor();
const learnedIds = new Set();
function learnFrom(msgs) {
	for (const m of msgs) {
		if ((m.type !== "message" && m.type !== "action") || !m.text || m.redacted || learnedIds.has(m.id)) continue;
		if (learnedIds.size >= 100_000) learnedIds.clear(); // only stops double-counting re-sent history; a tab open for months mustn't keep every id
		learnedIds.add(m.id);
		predictor.learn(m.text, m.self ? 2 : 1);
	}
}
let dictionaryLoad = null;
/** Load the word list once, the first time it's needed (about 200 KB, cached by the browser). */
export function ensureDictionary() {
	dictionaryLoad ||= fetch(wordsUrl)
		.then((r) => (r.ok ? r.text() : ""))
		.then((t) => t && predictor.setDictionary(t))
		.catch(() => (dictionaryLoad = null));
	return dictionaryLoad;
}

// ---------- derived ----------

export const activeBuffer = computed(() => state.buffers[state.active] || null);

// Panes and windows of closed conversations go too
watch(
	() => Object.keys(state.buffers).length,
	() => {
		if (state.auth === "authed" && Object.keys(state.buffers).length) pruneLayout((id) => !!state.buffers[id]);
	},
);
export const activeNetwork = computed(() => (activeBuffer.value ? state.networks[activeBuffer.value.netId] : null));

export const totalUnread = computed(() => {
	let unread = 0;
	let highlights = 0;
	for (const b of Object.values(state.buffers)) {
		if (b.muted || b.request) continue;
		// A DM counts its unread messages; a mention in one isn't counted a second time.
		if (b.type === "query") unread += b.unread || 0;
		else highlights += b.highlights || 0;
	}
	return { unread, highlights };
});

/** Ordered buffers for the sidebar: per network, server first, pinned, channels, queries. */
/** "Delete for me": removes messages from your own history on every device. Others still see them. */
export function hideMessages(bufId, msgids) {
	const buf = state.buffers[bufId];
	if (!buf || !msgids.length) return;
	const unsent = new Set();
	for (const m of state.messages[bufId] || []) if (msgids.includes(m.id) && (m.pending || m.failed)) unsent.add(m.id);
	if (unsent.size) state.messages[bufId] = state.messages[bufId].filter((m) => !unsent.has(m.id));
	const stored = msgids.filter((id) => !unsent.has(id));
	if (stored.length) send({ t: "hide", netId: buf.netId, bufId, msgids: stored });
}

/** Rearrange networks in the sidebar (saved on the server, so every device gets the same order). */
export function setNetworkOrder(ids) {
	state.networkOrder = ids;
	send({ t: "network-order", ids });
}
export function moveNetwork(netId, delta) {
	const ids = orderedNetworkIds();
	const i = ids.indexOf(netId);
	const j = i + delta;
	if (i === -1 || j < 0 || j >= ids.length) return;
	[ids[i], ids[j]] = [ids[j], ids[i]];
	setNetworkOrder(ids);
}
function orderedNetworkIds() {
	const ids = state.networkOrder.filter((id) => state.networks[id]);
	for (const id of Object.keys(state.networks)) if (!ids.includes(id)) ids.push(id);
	return ids;
}

export const sidebarTree = computed(() => {
	return orderedNetworkIds().map((id) => state.networks[id]).map((net) => {
		const bufs = Object.values(state.buffers).filter((b) => b.netId === net.id);
		const server = bufs.find((b) => b.type === "server");
		// Your arrangement first (Network config bufferOrder), anything not placed yet after it, A–Z
		const order = net.config?.bufferOrder || [];
		const rank = (b) => {
			const i = order.indexOf(bufKey(b));
			return i === -1 ? Infinity : i;
		};
		const byName = (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
		const pinned = bufs.filter((b) => b.pinned && b.type !== "server").sort(byName);
		const channels = bufs.filter((b) => b.type === "channel" && !b.pinned).sort(byName);
		const queries = bufs.filter((b) => b.type === "query" && !b.pinned && !b.request).sort(byName);
		const requests = bufs.filter((b) => b.type === "query" && !b.pinned && b.request).sort(byName);
		return { net, server, pinned, channels, queries, requests };
	});
});

const bufKey = (b) => b.id.slice(b.netId.length + 1);

/** Save a new sidebar order for one group (pinned, channels or DMs) of a network. */
export function setGroupOrder(netId, groupIds) {
	const g = sidebarTree.value.find((x) => x.net.id === netId);
	if (!g) return;
	const groups = [g.pinned, g.channels, g.queries].map((list) => list.map((b) => b.id));
	const gi = groups.findIndex((ids) => groupIds.length === ids.length && groupIds.every((id) => ids.includes(id)));
	if (gi === -1) return;
	groups[gi] = groupIds;
	const keys = groups.flat().map((id) => id.slice(netId.length + 1));
	const net = state.networks[netId];
	if (net) net.config = { ...(net.config || {}), bufferOrder: keys }; // show it straight away
	send({ t: "buffer-order", netId, keys });
}

/** Move a channel / DM one place up (-1) or down (+1) within its group. */
export function moveBuffer(bufId, delta) {
	const b = state.buffers[bufId];
	const g = b && sidebarTree.value.find((x) => x.net.id === b.netId);
	if (!g) return;
	const list = [g.pinned, g.channels, g.queries, g.requests].find((l) => l.some((x) => x.id === bufId)).map((x) => x.id);
	const i = list.indexOf(bufId);
	const j = i + delta;
	if (j < 0 || j >= list.length) return;
	[list[i], list[j]] = [list[j], list[i]];
	setGroupOrder(b.netId, list);
}
export function groupPosition(bufId) {
	const b = state.buffers[bufId];
	const g = b && sidebarTree.value.find((x) => x.net.id === b.netId);
	const list = g && [g.pinned, g.channels, g.queries, g.requests].find((l) => l.some((x) => x.id === bufId));
	return list ? { index: list.findIndex((x) => x.id === bufId), size: list.length } : { index: 0, size: 1 };
}

export const flatBufferOrder = computed(() =>
	sidebarTree.value.flatMap((g) => [g.server, ...g.pinned, ...g.channels, ...g.queries, ...g.requests].filter(Boolean).map((b) => b.id)),
);

/** The name shown top-left and in the browser tab: config "title", else the network's name for guests, else config "name" (Orivel). */
export function brandName() {
	return state.server?.title || state.title || (state.guest ? state.guest.network : null) || appName();
}
