// Right-click actions for users, grouped by role.
//
// Every action is a command template. Placeholders:
//   {nick} {user} {host} {account} {hostmask}=user@host {banmask}=*!*@host
//   {accountban} (account extban, e.g. ~a:alice / $a:alice) {channel} {me}
// Values in prompts are written as {reason}, {duration}, … and are asked for
// in a small dialog before the command runs. Several commands can be given,
// one per line (e.g. ban + kick).

export const ROLES = [
	{ id: "regular", label: "Everyone", hint: "Useful to every user" },
	{ id: "chanop", label: "Channel operator", hint: "Shown when you have +o/+h in the channel" },
	{ id: "ircop", label: "IRC operator", hint: "Shown when you are opered up (+o user mode)" },
	{ id: "custom", label: "Your own actions", hint: "Command templates you define" },
];

export const PROFILES = [
	{ id: "auto", label: "Automatic", hint: "Show each section only when you actually have that privilege" },
	{ id: "regular", label: "Regular user", hint: "Only the everyday actions" },
	{ id: "chanop", label: "Channel operator", hint: "Everyday + channel moderation" },
	{ id: "ircop", label: "IRC operator", hint: "Everything, including network-wide oper tools" },
	{ id: "custom", label: "Hand-picked", hint: "Exactly the items you tick below" },
];

/** Oper command syntax differs per IRCd. */
export const IRCD_FAMILIES = [
	{ id: "auto", label: "Detect from server" },
	{ id: "unreal", label: "UnrealIRCd" },
	{ id: "inspircd", label: "InspIRCd" },
	{ id: "solanum", label: "Solanum / Charybdis / ratbox" },
	{ id: "ergo", label: "Ergo" },
	{ id: "generic", label: "Generic" },
];

export function detectIrcd(version) {
	const v = String(version || "").toLowerCase();
	if (v.includes("unreal")) return "unreal";
	if (v.includes("inspircd")) return "inspircd";
	if (/solanum|charybdis|ratbox|hybrid|ircd-seven/.test(v)) return "solanum";
	if (/ergo|oragono/.test(v)) return "ergo";
	return "generic";
}

const REASON = { key: "reason", label: "Reason", default: "" };
// Who exactly a ban/shun hits: chosen in the dialog from what we know about the user.
const TARGET = { key: "target", label: "Who to match", options: (c) => maskChoices(c) };
const IPMASK = { key: "ipmask", label: "IP / range", options: (c) => maskChoices(c, { ipOnly: true }) };

const isV4 = (x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(x || "");
const isV6 = (x) => /^[0-9a-f:]+$/i.test(x || "") && (x || "").includes(":");
function v6Groups(ip) {
	const [h, t] = ip.includes("::") ? ip.split("::") : [ip, null];
	const a = h ? h.split(":") : [];
	const b = t ? t.split(":") : [];
	return [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b].map((g) => parseInt(g || "0", 16));
}
function v6Prefix(ip, bits) {
	const g = v6Groups(ip).slice(0, bits / 16).map((x) => x.toString(16));
	return `${g.join(":")}::/${bits}`;
}

/**
 * Mask choices for G-line / K-line / shun / Z-line, best first:
 *   IRCCloud (ident uid123/sid123): uid123@* — the host/IP is shared by everyone there.
 *   IPv4: the /24, the exact IP.   IPv6: the /64, the /48, the exact IP.
 *   The visible (often cloaked) host, and the real hostname when an oper WHOIS revealed it.
 */
export function maskChoices(c, { ipOnly = false } = {}) {
	const ident = String(c.user || "").replace(/^~/, "");
	const u = c.userObj || {};
	const ip = u.ip || (isV4(c.host) || isV6(c.host) ? c.host : null);
	const pre = ipOnly ? "" : "*@";
	const out = [];
	// IRCCloud: many people share each IRCCloud server's IP and host, so only ever match this one
	// person, by their unique ident (uid123456 / sid123456). Never an IP, range or shared host.
	if (c.sharedGateway) {
		if (ipOnly) return [];
		if (/^[us]id\d+$/i.test(ident)) out.push({ value: `${ident}@*`, label: `${ident}@*  — this IRCCloud user only` });
		return out;
	}
	if (isV4(ip)) {
		const r = ip.split(".").slice(0, 3).join(".") + ".0/24";
		out.push({ value: pre + r, label: `${pre}${r}  — their /24 range` });
		out.push({ value: pre + ip, label: `${pre}${ip}  — this IP only` });
	} else if (isV6(ip)) {
		out.push({ value: pre + v6Prefix(ip, 64), label: `${pre}${v6Prefix(ip, 64)}  — their /64 (one connection/home)` });
		out.push({ value: pre + v6Prefix(ip, 48), label: `${pre}${v6Prefix(ip, 48)}  — the /48 (whole site)` });
		out.push({ value: pre + ip, label: `${pre}${ip}  — this exact address` });
	}
	if (!ipOnly) {
		if (u.realHost && u.realHost !== ip && u.realHost !== c.host) out.push({ value: `*@${u.realHost}`, label: `*@${u.realHost}  — their real hostname` });
		if (c.host && c.host !== ip) out.push({ value: `*@${c.host}`, label: `*@${c.host}  — their visible host${ip ? "" : " (cloaked?)"}` });
	}
	if (!out.length && c.host) out.push({ value: pre + c.host, label: pre + c.host });
	return out;
}
const DURATION = {
	key: "duration",
	label: "Duration",
	default: "1d",
	hint: "Or type one: 30m, 2h, 3d, 2w…",
	presets: null, // set below
};
export const DURATION_PRESETS = [
	{ value: "1h", label: "1 hour" },
	{ value: "1d", label: "1 day" },
	{ value: "7d", label: "1 week" },
	{ value: "30d", label: "30 days" },
	{ value: "0", label: "Permanent" },
];
DURATION.presets = DURATION_PRESETS;

const OPER = {
	kill: { generic: "/kill {nick} :{reason}" },
	gline: {
		unreal: "/gline {target} {duration} :{reason}",
		inspircd: "/gline {target} {duration} :{reason}",
		solanum: "/kline {minutes} {target} :{reason}",
		ergo: "/kline andkill duration {duration} *!{target} :{reason}",
		generic: "/gline {target} {duration} :{reason}",
	},
	kline: {
		unreal: "/kline {target} {duration} :{reason}",
		inspircd: "/kline {target} {duration} :{reason}",
		solanum: "/kline {minutes} {target} :{reason}",
		ergo: "/kline andkill duration {duration} *!{target} :{reason}",
		generic: "/kline {target} {duration} :{reason}",
	},
	shun: {
		unreal: "/shun {target} {duration} :{reason}",
		inspircd: "/shun {nick} {duration} :{reason}",
	},
	unshun: {
		unreal: "/shun -{target}",
		inspircd: "/shun {nick}",
	},
	zline: {
		unreal: "/zline *@{ipmask} {duration} :{reason}",
		inspircd: "/zline {ipmask} {duration} :{reason}",
		solanum: "/dline {minutes} {ipmask} :{reason}",
		ergo: "/dline andkill duration {duration} {ipmask} :{reason}",
	},
	sajoin: { unreal: "/sajoin {nick} {target}", inspircd: "/sajoin {nick} {target}", ergo: "/sajoin {nick} {target}" },
	sapart: { unreal: "/sapart {nick} {channel}", inspircd: "/sapart {nick} {channel}" },
	sanick: { unreal: "/svsnick {nick} {newnick}", inspircd: "/sanick {nick} {newnick}", ergo: "/sanick {nick} {newnick}" },
	chghost: { unreal: "/chghost {nick} {newhost}", inspircd: "/chghost {nick} {newhost}", ergo: "/chghost {nick} {newhost}" },
	operwhois: { generic: "/whois {nick} {nick}" },
	spamfilter: { unreal: "/spamfilter add -simple p kill - {reason} {pattern}" },
};

/**
 * The built-in catalogue. `when(ctx)` hides an action that makes no sense for this target
 * (e.g. "Op" on someone who already has +o); `template` may be a function of ctx.
 */
export const ACTIONS = [
	// ----- everyone -----
	{ id: "profile", role: "regular", label: "View profile", icon: "user", builtin: "profile" },
	{ id: "message", role: "regular", label: "Send message", icon: "send", builtin: "message", when: (c) => !c.isMe },
	// Opens the DM with its stored history; works when they're offline or share no channel with you
	{ id: "history", role: "regular", label: "Previous messages", icon: "speech", builtin: "message", when: (c) => !c.isMe },
	{ id: "call", role: "regular", label: "Voice call", icon: "phone", builtin: "call", when: (c) => c.calls && !c.isMe },
	{ id: "videocall", role: "regular", label: "Video call", icon: "video", builtin: "videocall", when: (c) => c.calls && c.callsVideo && !c.isMe },
	{ id: "callallow", role: "regular", label: "Allow to call me", icon: "phone", builtin: "callallow", when: (c) => c.calls && !c.isMe && !c.callAllowed },
	{ id: "callblock", role: "regular", label: "Not allowed to call me", icon: "phone-off", builtin: "callblock", when: (c) => c.calls && !c.isMe && c.callAllowed },
	{ id: "mention", role: "regular", label: "Mention", icon: "at", builtin: "mention", when: (c) => !c.isMe },
	{ id: "whois", role: "regular", label: "WHOIS", icon: "info", template: "/whois {nick}" },
	{ id: "copynick", role: "regular", label: "Copy nick", icon: "copy", builtin: "copy:{nick}" },
	{ id: "copymask", role: "regular", label: "Copy hostmask", icon: "copy", builtin: "copy:{nick}!{user}@{host}", when: (c) => c.host },
	{ id: "invite", role: "regular", label: "Invite to {channel}", icon: "plus", template: "/invite {nick} {channel}", when: (c) => c.channel && !c.inChannel },
	// The notify list (/notify): kept with the network, watched with MONITOR. Id "monitor" kept for saved menus.
	{ id: "monitor", role: "regular", label: "Add to notify list", icon: "bell", template: "/notify {nick}", when: (c) => c.features.monitor && !c.isMe && !c.onNotify && !c.guestNoAccount },
	{ id: "unnotify", role: "regular", label: "Remove from notify list", icon: "bell", template: "/notify -r {nick}", when: (c) => c.onNotify },
	{ id: "ctcpversion", role: "regular", label: "CTCP VERSION", icon: "terminal", template: "/ctcp {nick} VERSION", when: (c) => !c.isMe },
	{ id: "ctcpping", role: "regular", label: "CTCP PING", icon: "terminal", template: "/ctcp {nick} PING {timestamp}", when: (c) => !c.isMe },
	{ id: "ignore", role: "regular", label: "Ignore", icon: "eye-off", template: "/ignore {nick}", when: (c) => !c.isMe && !c.ignored },
	{ id: "unignore", role: "regular", label: "Stop ignoring", icon: "eye", template: "/unignore {nick}", when: (c) => c.ignored },

	// ----- channel operator -----
	{ id: "op", role: "chanop", label: "Give op (+o)", icon: "shield", template: "/op {nick}", when: (c) => c.inChannel && !c.targetModes.includes("o") },
	{ id: "deop", role: "chanop", label: "Take op (−o)", icon: "shield", template: "/deop {nick}", when: (c) => c.inChannel && c.targetModes.includes("o") },
	{ id: "halfop", role: "chanop", label: "Give half-op (+h)", icon: "shield", template: "/mode {channel} +h {nick}", when: (c) => c.inChannel && c.prefixModes.includes("h") && !c.targetModes.includes("h") },
	{ id: "dehalfop", role: "chanop", label: "Take half-op (−h)", icon: "shield", template: "/mode {channel} -h {nick}", when: (c) => c.inChannel && c.targetModes.includes("h") },
	{ id: "voice", role: "chanop", label: "Give voice (+v)", icon: "speech", template: "/voice {nick}", when: (c) => c.inChannel && !c.targetModes.includes("v") },
	{ id: "devoice", role: "chanop", label: "Take voice (−v)", icon: "speech", template: "/devoice {nick}", when: (c) => c.inChannel && c.targetModes.includes("v") },
	{ id: "kick", role: "chanop", label: "Kick…", icon: "logout", template: "/kick {nick} {reason}", prompts: [{ ...REASON, default: "Please behave" }], when: (c) => c.inChannel && !c.isMe },
	{ id: "quiet", role: "chanop", label: "Quiet (mute)", icon: "bell-off", template: (c) => `/mode {channel} ${c.quietMode} ${c.quietPrefix}{banmask}`, when: (c) => c.channel && !c.isMe },
	{ id: "unquiet", role: "chanop", label: "Un-quiet", icon: "bell", template: (c) => `/mode {channel} ${c.quietMode.replace("+", "-")} ${c.quietPrefix}{banmask}`, when: (c) => c.channel && !c.isMe },
	{ id: "ban", role: "chanop", label: "Ban host (*!*@host)", icon: "x", template: "/mode {channel} +b {banmask}", when: (c) => c.channel && !c.isMe },
	{ id: "banaccount", role: "chanop", label: "Ban account", icon: "x", template: "/mode {channel} +b {accountban}", when: (c) => c.channel && !c.isMe && c.account && c.accountban },
	{ id: "kickban", role: "chanop", label: "Kick + ban…", icon: "trash", danger: true, template: "/mode {channel} +b {banmask}\n/kick {nick} {reason}", prompts: [{ ...REASON, default: "Banned" }], when: (c) => c.inChannel && !c.isMe },
	{ id: "unban", role: "chanop", label: "Remove host ban", icon: "check", template: "/mode {channel} -b {banmask}", when: (c) => c.channel && !c.isMe },
	{ id: "invex", role: "chanop", label: "Add invite exception (+I)", icon: "check", template: "/mode {channel} +I {banmask}", when: (c) => c.channel && c.chanmodesA.includes("I") },

	// ----- IRC operator -----
	{ id: "operwhois", role: "ircop", label: "Remote WHOIS (real host/IP)", icon: "search", oper: "operwhois" },
	{ id: "kill", role: "ircop", label: "Kill…", icon: "x", danger: true, oper: "kill", prompts: [{ ...REASON, default: "Disconnected by an operator" }], confirm: true, when: (c) => !c.isMe },
	{ id: "kline", role: "ircop", label: "K-line (this server)…", icon: "shield", danger: true, oper: "kline", prompts: [TARGET, DURATION, { ...REASON, default: "Banned from this server" }], confirm: true, when: (c) => !c.isMe && c.host },
	{ id: "gline", role: "ircop", label: "G-line (network ban)…", icon: "globe", danger: true, oper: "gline", prompts: [TARGET, DURATION, { ...REASON, default: "Banned from this network" }], confirm: true, when: (c) => !c.isMe && c.host },
	// An IP ban on a shared gateway (IRCCloud…) would ban everyone using it: not offered there.
	{ id: "zline", role: "ircop", label: "Z-line / D-line (IP ban)…", icon: "globe", danger: true, oper: "zline", prompts: [IPMASK, DURATION, { ...REASON, default: "Banned" }], confirm: true, when: (c) => !c.isMe && c.host && !c.sharedGateway && (isV4(c.userObj?.ip || c.host) || isV6(c.userObj?.ip || c.host)) },
	{ id: "shun", role: "ircop", label: "Shun…", icon: "bell-off", danger: true, oper: "shun", prompts: [TARGET, DURATION, { ...REASON, default: "Shunned" }], when: (c) => !c.isMe },
	{ id: "unshun", role: "ircop", label: "Remove shun…", icon: "bell", oper: "unshun", prompts: [TARGET], when: (c) => !c.isMe && c.host },
	{ id: "sajoin", role: "ircop", label: "Force join…", icon: "hash", oper: "sajoin", prompts: [{ key: "target", label: "Channel", default: "{channel}" }] },
	{ id: "sapart", role: "ircop", label: "Force part from {channel}", icon: "logout", oper: "sapart", when: (c) => c.inChannel },
	{ id: "sanick", role: "ircop", label: "Force nick change…", icon: "edit", oper: "sanick", prompts: [{ key: "newnick", label: "New nick", default: "Guest{random}" }] },
	{ id: "chghost", role: "ircop", label: "Change host…", icon: "edit", oper: "chghost", prompts: [{ key: "newhost", label: "New host", default: "{nick}.users.example" }] },
];

/**
 * `confirm` means one of two things. A string is the wording for a second click on the menu item
 * itself (conversation actions); `true` means "always show the dialog" (Kill, the bans).
 */
export const secondClickLabel = (action) => (typeof action?.confirm === "string" ? action.confirm : "");

/** Default enabled items for each hand-picked profile (used to seed "custom"). */
export function defaultsForProfile(profile) {
	const roles = { regular: ["regular"], chanop: ["regular", "chanop"], ircop: ["regular", "chanop", "ircop"] }[profile] || ["regular", "chanop", "ircop"];
	return Object.fromEntries(ACTIONS.map((a) => [a.id, roles.includes(a.role) && !["ctcpping", "copymask", "invex", "zline"].includes(a.id)]));
}

/** Which role sections are visible for a given profile and privilege context. */
export function visibleRoles(profile, ctx) {
	switch (profile) {
		case "regular":
			return ["regular", "custom"];
		case "chanop":
			return ["regular", "chanop", "custom"];
		case "ircop":
		case "custom":
			return ["regular", "chanop", "ircop", "custom"];
		default: // auto
			return ["regular", ctx.amChanop && "chanop", ctx.amOper && "ircop", "custom"].filter(Boolean);
	}
}

export function operTemplate(key, family) {
	const t = OPER[key];
	if (!t) return null;
	return t[family] ?? t.generic ?? null;
}

/** Convert "1d", "90m", "2h", "0" into minutes (for Solanum-style KLINE). */
export function toMinutes(d) {
	const m = /^(\d+)\s*([smhdw]?)$/i.exec(String(d).trim());
	if (!m) return String(d);
	const n = parseInt(m[1], 10);
	const mult = { s: 1 / 60, m: 1, h: 60, d: 1440, w: 10080, "": 1 }[m[2].toLowerCase()];
	return n === 0 ? "" : String(Math.max(1, Math.round(n * mult)));
}

/** Fill {placeholders}. Unknown keys are left intact so prompts can fill them later. */
export function fill(template, vals) {
	return template.replace(/\{(\w+)\}/g, (m, k) => (vals[k] !== undefined && vals[k] !== null ? String(vals[k]) : m));
}

/** Extract placeholder keys still unfilled after applying vals. */
export function missingKeys(template, vals) {
	return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => vals[k] === undefined || vals[k] === null))];
}

/** Ban/quiet helpers that adapt to the server's ISUPPORT. */
export function maskHelpers(isupport, prefixModes) {
	const chanmodes = (isupport.CHANMODES || "beI,k,l,imnpst").split(",");
	const ext = /^([^,]*),(.*)$/.exec(isupport.EXTBAN || "") || null;
	const extPrefix = ext ? ext[1] : "";
	const extLetters = ext ? ext[2] : "";
	// Unreal ≥6 uses ~account:, older ~a:; Solanum $a:; InspIRCd R: (no prefix)
	const accountban = (account) => {
		if (!account) return null;
		if (extLetters.includes("a")) return `${extPrefix}a:${account}`;
		if (extLetters.includes("R")) return `${extPrefix}R:${account}`;
		return null;
	};
	let quietMode = "+q";
	let quietPrefix = "";
	if (chanmodes[0]?.includes("q") && !prefixModes.includes("q")) {
		quietMode = "+q";
	} else if (extLetters.includes("q")) {
		quietMode = "+b";
		quietPrefix = `${extPrefix}q:`;
	} else if (extLetters.includes("m")) {
		quietMode = "+b";
		quietPrefix = `${extPrefix}m:`; // InspIRCd mute extban
	}
	return { accountban, quietMode, quietPrefix, chanmodesA: chanmodes[0] || "" };
}
