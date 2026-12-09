import { t } from "./i18n.js";
// Builds the context an action is evaluated in, and resolves which actions to show.
import { state, getUser, callAllowed } from "../store.js";
import { fold } from "./format.js";
import { ACTIONS, ROLES, visibleRoles, defaultsForProfile, detectIrcd, operTemplate, maskHelpers, fill, toMinutes } from "./actions.js";

/** hint: what a WHOIS card knows (user, host, ip, realHost), for when the user list doesn't. */
export function buildContext(netId, nick, bufId, hint = null) {
	const net = state.networks[netId] || {};
	const buf = state.buffers[bufId];
	const channel = buf?.type === "channel" && buf.netId === netId ? buf : null;
	const members = channel ? state.members[channel.id] || {} : {};
	const known = getUser(netId, nick) || { nick };
	const u = hint ? { ...hint, ...Object.fromEntries(Object.entries(known).filter(([, v]) => v != null && v !== "")) } : known;
	const isupport = net.isupport || {};
	const pm = /^\(([^)]*)\)/.exec(isupport.PREFIX || "(ov)@+");
	const prefixModes = pm ? pm[1] : "ov";
	const myModes = members[fold(net.nick)] || "";
	const helpers = maskHelpers(isupport, prefixModes);
	const family = state.prefs.ircdFamily && state.prefs.ircdFamily !== "auto" ? state.prefs.ircdFamily : detectIrcd(net.ircd);
	const ignores = (net.config?.ignores || []).map((x) => fold(x));
	const host = u.host || null;
	// Shared gateways (IRCCloud: ident uid123456/sid123456 on *.irccloud.com) put many people
	// behind the same host/IP, so ban/shun them by their unique ident instead of the host.
	const ident = u.user || "";
	const sharedGateway = /^~?[us]id\d+$/i.test(ident) || /(^|\.)irccloud\.com$/i.test(host || "") || /(^|\.)irccloud\.com$/i.test(u.realHost || "");
	const ctx = {
		net,
		netId,
		bufId,
		nick: u.nick || nick,
		user: u.user || "*",
		host,
		sharedGateway,
		account: u.account || null,
		channel: channel?.name || null,
		me: net.nick,
		isMe: fold(nick) === fold(net.nick),
		inChannel: !!channel && fold(nick) in members,
		targetModes: members[fold(nick)] || "",
		myModes,
		prefixModes,
		amChanop: /[qaoh]/.test(myModes),
		amOper: !!net.oper,
		features: net.features || {},
		calls: !!state.server?.calls && !state.guest && !!net.account, // voice calls are on (config "calls") and you're logged in to services
		callsVideo: !!state.server?.callsVideo,
		callAllowed: callAllowed(netId, nick),
		ignored: ignores.includes(fold(nick)),
		onNotify: (net.config?.notify || []).some((x) => fold(x) === fold(nick)),
		guestNoAccount: !!state.guest && !net.account, // guests keep a notify list only for a registered nick
		family,
		userObj: u,
		...helpers,
	};
	ctx.vals = {
		nick: ctx.nick,
		user: ctx.user,
		host: host || "*",
		account: ctx.account,
		hostmask: `${ctx.user}@${host || "*"}`,
		banmask: sharedGateway && ident ? `*!${ident.replace(/^~/, "")}@*` : host ? `*!*@${host}` : `${ctx.nick}!*@*`,
		accountban: helpers.accountban(ctx.account),
		channel: ctx.channel,
		me: ctx.me,
		timestamp: String(Math.floor(Date.now() / 1000)),
		random: String(Math.floor(Math.random() * 10000)),
	};
	ctx.accountban = ctx.vals.accountban;
	return ctx;
}

export function isEnabled(action) {
	const o = state.prefs.menuItems?.[action.id];
	if (o !== undefined) return o;
	return defaultsForProfile("ircop")[action.id] ?? true;
}

/** Resolve the template for an action in a context (or null if unsupported on this IRCd). */
export function templateFor(action, ctx) {
	if (action.oper) return operTemplate(action.oper, ctx.family);
	if (typeof action.template === "function") return action.template(ctx);
	return action.template || null;
}

/** Sections of actions to show for this context. */
export function menuSections(ctx) {
	const roles = visibleRoles(state.prefs.menuProfile, ctx);
	const all = [
		...ACTIONS,
		...(state.prefs.customActions || []).map((a) => ({ ...a, role: a.role || "custom", custom: true, icon: a.icon || "terminal" })),
	];
	return ROLES.filter((r) => roles.includes(r.id))
		.map((r) => ({
			...r,
			items: all.filter((a) => {
				if ((a.role || "custom") !== r.id) return false;
				if (!a.custom && !isEnabled(a)) return false;
				if (a.custom && a.enabled === false) return false;
				if (a.when && !a.when(ctx)) return false;
				if (!a.builtin && !templateFor(a, ctx)) return false;
				return true;
			}),
		}))
		.filter((s) => s.items.length);
}

/** Expand a template into the final command lines given prompt answers. */
export function expand(template, ctx, answers = {}) {
	const vals = { ...ctx.vals, ...answers };
	if (answers.duration !== undefined) vals.minutes = toMinutes(answers.duration);
	return fill(template, vals)
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.map((l) => l.replace(/\s+:\s*$/, "")) // drop empty trailing reasons
		.map((l) => l.replace(/ duration 0 /, " ")); // Ergo: permanent = no duration at all
}

export function label(action, ctx) {
	return fill(t(action.label), ctx.vals); // translated first; its {placeholders} are kept
}
