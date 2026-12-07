import { t } from "./i18n.js";
// "Did you mean …?" for the message box: likely typos in commands, services commands, nicks and
// channels, judged against what Orivel knows about the current window and network (who's here, the
// IRCd, the channels). It only suggests: the page asks before sending, and Enter again sends
// exactly what was typed. Pure functions, no Vue or DOM, so the tests can run it in Node.

/** Commands Orivel itself handles, including the short forms commands.js accepts. */
const ORIVEL_ALIASES = ["j", "leave", "w", "q", "privmsg", "module", "modules", "quit", "disconnect", "connect", "close", "clear", "help"];

/** Plain IRC commands any server understands (sent through as they are). */
const COMMON = [
	"list", "who", "whowas", "names", "motd", "info", "version", "time", "admin", "links", "map", "lusers",
	"stats", "oper", "kill", "wallops", "knock", "silence", "watch", "userip", "userhost", "ison", "ping",
	"cap", "pass", "user", "away", "nick", "mode", "topic", "kick", "invite", "part", "join", "notice",
	"privmsg", "quit", "whois", "rules", "helpop", "metadata", "chathistory", "monitor", "setname", "tagmsg",
];

/** Operator commands by IRCd family (see detectIrcd in actions.js). */
const IRCD_COMMANDS = {
	unreal: ["kline", "gline", "zline", "gzline", "shun", "tempshun", "spamfilter", "eline", "sajoin", "sapart", "samode", "sanick", "chghost", "chgident", "chgname", "sethost", "setident", "rehash", "restart", "die", "squit", "connect", "trace", "close", "dccdeny", "undccdeny", "tsctl", "globops", "locops", "adchat", "nachat", "chatops", "opermotd", "botmotd", "credits", "license", "mkpasswd", "dline", "elineadd", "svsnick", "rmtkl", "tline"],
	inspircd: ["kline", "gline", "zline", "eline", "qline", "shun", "cban", "sajoin", "sapart", "samode", "sanick", "saquit", "sakick", "satopic", "chghost", "chgident", "chgname", "sethost", "setident", "rehash", "die", "restart", "globops", "filter", "clones", "check", "alltime", "commands", "modenotice", "opermotd", "rconnect", "rsquit"],
	solanum: ["kline", "unkline", "dline", "undline", "xline", "unxline", "resv", "unresv", "rehash", "die", "restart", "testline", "testmask", "masktrace", "chantrace", "scan", "operwall", "locops", "okick", "etrace", "privs", "grant"],
	ergo: ["kline", "dline", "unkline", "undline", "sajoin", "sanick", "uban", "defcon", "rehash", "die", "histserv", "ns", "cs", "hs"],
	generic: [],
};

/** Services and the sub-commands they take (Anope and Atheme together). */
const SERVICES = {
	nickserv: ["identify", "register", "group", "ungroup", "drop", "ghost", "recover", "release", "regain", "info", "list", "set", "saset", "access", "cert", "alist", "glist", "logout", "status", "update", "confirm", "resend", "resetpass", "sendpass", "suspend", "unsuspend", "help", "verify", "listchans", "vhost", "taxonomy", "freeze", "mark", "getemail"],
	chanserv: ["register", "drop", "info", "list", "op", "deop", "voice", "devoice", "halfop", "dehalfop", "protect", "deprotect", "owner", "deowner", "kick", "kickban", "ban", "unban", "invite", "topic", "clear", "set", "access", "aop", "sop", "vop", "hop", "qop", "xop", "flags", "akick", "levels", "mode", "enforce", "status", "suspend", "unsuspend", "getkey", "entrymsg", "seen", "help", "sync", "why", "recover", "quiet", "unquiet", "template", "sendpass", "appendtopic", "topiclock", "clone", "log", "updown", "up", "down"],
	memoserv: ["send", "read", "list", "del", "delete", "cancel", "info", "set", "check", "rsend", "staff", "ignore", "help", "forward", "sendops", "sendgroup", "sendall"],
	operserv: ["akill", "sqline", "snline", "sgline", "kill", "mode", "kick", "global", "stats", "ignore", "jupe", "raw", "reload", "restart", "shutdown", "session", "exception", "news", "logonnews", "opernews", "randomnews", "noop", "chanlist", "userlist", "svsnick", "svsjoin", "svspart", "defcon", "forbid", "info", "set", "update", "login", "logout", "help", "modlist", "modload", "modunload", "oper", "admin", "dns", "clearmodes", "klinechan", "rwatch", "rmatch", "soper", "compare", "specs", "greplog"],
	botserv: ["bot", "botlist", "assign", "unassign", "info", "set", "kick", "badwords", "act", "say", "help", "copy"],
	hostserv: ["on", "off", "request", "activate", "reject", "waiting", "set", "setall", "del", "delall", "list", "group", "help", "offer", "take", "vhost", "offerlist", "unoffer"],
	authserv: ["auth", "hello", "register", "help"],
};
const SERVICE_OF = {
	ns: "nickserv", nickserv: "nickserv", cs: "chanserv", chanserv: "chanserv", ms: "memoserv", memoserv: "memoserv",
	os: "operserv", operserv: "operserv", bs: "botserv", botserv: "botserv", hs: "hostserv", hostserv: "hostserv",
	as: "authserv", authserv: "authserv",
};

/** Commands whose first argument is a nick / a channel. */
const NICK_TARGET = new Set(["msg", "privmsg", "query", "q", "whois", "w", "notice", "invite", "kick", "ctcp", "op", "deop", "voice", "devoice"]);
const CHANNEL_TARGET = new Set(["join", "j", "part", "leave"]);

const NICK_RE = /^[A-Za-z[\]\\`_^{|}][A-Za-z0-9[\]\\`_^{|}-]*$/;

/** Damerau–Levenshtein (optimal string alignment): a swapped pair of letters counts as one edit. */
export function editDistance(a, b, max = 3) {
	if (a === b) return 0;
	if (Math.abs(a.length - b.length) > max) return max + 1;
	const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
	for (let j = 1; j <= b.length; j++) d[0][j] = j;
	for (let i = 1; i <= a.length; i++) {
		let rowMin = Infinity;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
			rowMin = Math.min(rowMin, d[i][j]);
		}
		if (rowMin > max) return max + 1;
	}
	return d[a.length][b.length];
}

/** Is `typed` just `known` with one letter pressed twice (aopp, pixiey)? */
function doubledKey(typed, known) {
	if (typed.length !== known.length + 1) return false;
	for (let i = 1; i < typed.length; i++) {
		if (typed[i] === typed[i - 1] && typed.slice(0, i) + typed.slice(i + 1) === known) return true;
	}
	return false;
}

/** How far off a word may be: one edit for short words, two from 6 characters. */
const allowance = (word) => (word.length < 3 ? 0 : word.length < 6 ? 1 : 2);

/**
 * The closest known name to `word`, or null. `norm` folds case the way the network does.
 * Nothing when the word is known, when it's a longer version of a known name (#help2 isn't a typo
 * of #help), or when two names are equally close (no guessing).
 */
export function closest(word, known, norm = (s) => s.toLowerCase()) {
	const w = norm(word);
	const max = allowance(w);
	if (!max) return null;
	let best = null;
	let bestD = max + 1;
	let tie = false;
	const seen = new Set();
	for (const k of known) {
		const n = norm(k);
		if (seen.has(n)) continue;
		seen.add(n);
		if (n === w) return null; // it's right
		const doubled = doubledKey(w, n);
		if (w.startsWith(n) && !doubled) continue; // an extension of a known name (#help2), not a typo
		// Short words: a different length only for a doubled key (aopp → aop), not a dropped or added
		// letter that changes the meaning (cban isn't a typo of ban).
		if (w.length < 5 && n.length !== w.length && !doubled) continue;
		const dist = editDistance(w, n, max);
		if (dist < bestD) {
			best = k;
			bestD = dist;
			tie = false;
		} else if (dist === bestD && dist <= max) tie = true;
	}
	return best && !tie ? best : null;
}

/**
 * A suggested fix for `text` as typed in a window, or null.
 * ctx: { commands: [Orivel command names], ircd: "unreal"|"inspircd"|…, members: [nicks in this
 * window], users: [nicks known on the network], channels: [channel names on the network], me,
 * fold: the network's case folding }
 * Returns { text, reason } where `text` is the whole corrected line.
 */
export function suggestFix(text, ctx = {}) {
	const fold = ctx.fold || ((s) => s.toLowerCase());
	const line = String(text || "");
	if (!line.trim() || line.includes("\n")) return null;

	if (line.startsWith("/") && !line.startsWith("//")) {
		const m = /^\/(\S+)(\s+([\s\S]*))?$/.exec(line);
		if (!m) return null;
		const cmd = m[1];
		const rest = m[3] || "";
		const lc = cmd.toLowerCase();
		const known = [...(ctx.commands || []), ...ORIVEL_ALIASES, ...COMMON, ...(IRCD_COMMANDS[ctx.ircd] || []), ...Object.keys(SERVICE_OF)];
		if (!known.includes(lc)) {
			if (!/^[a-z]+$/i.test(cmd)) return null;
			const fix = closest(lc, known);
			return fix ? { text: `/${fix}${m[2] || ""}`, reason: t("/{command} isn't a command here", { command: cmd }) } : null;
		}
		const args = rest.split(/\s+/).filter(Boolean);
		// /cs aop … , /msg ChanServ aop …
		let service = SERVICE_OF[lc];
		let subIndex = 0;
		if (!service && (lc === "msg" || lc === "privmsg" || lc === "query" || lc === "q") && args[0]) {
			service = SERVICE_OF[args[0].toLowerCase()];
			subIndex = 1;
		}
		if (service && args[subIndex]) {
			const sub = args[subIndex];
			const fix = /^[a-z]+$/i.test(sub) && !SERVICES[service].includes(sub.toLowerCase()) && closest(sub.toLowerCase(), SERVICES[service]);
			if (fix) return { text: replaceArg(line, cmd, rest, subIndex, fix.toUpperCase()), reason: t("{service} has no {command} command", { service: titleCase(service), command: sub.toUpperCase() }) };
			return null;
		}
		if (NICK_TARGET.has(lc) && args[0] && NICK_RE.test(args[0]) && !SERVICE_OF[args[0].toLowerCase()] && !/serv$/i.test(args[0])) {
			const pool = lc === "kick" || lc === "op" || lc === "deop" || lc === "voice" || lc === "devoice" ? ctx.members || [] : [...(ctx.members || []), ...(ctx.users || [])];
			const fix = closest(args[0], pool.filter((n) => fold(n) !== fold(ctx.me || "")), fold);
			if (fix) return { text: replaceArg(line, cmd, rest, 0, fix), reason: t("nobody here is called {nick}", { nick: args[0] }) };
			return null;
		}
		if (CHANNEL_TARGET.has(lc) && args[0] && /^[#&]/.test(args[0])) {
			const fix = closest(args[0], ctx.channels || [], fold);
			if (fix) return { text: replaceArg(line, cmd, rest, 0, fix), reason: t("you're not in {channel}", { channel: args[0] }) };
		}
		return null;
	}

	// "Nick: message" / "Nick, message" addressed to someone in this window
	const a = /^([^\s:,]{3,})([:,])(\s|$)/.exec(line);
	if (a && NICK_RE.test(a[1]) && !/^\d/.test(a[1])) {
		const pool = (ctx.members || []).filter((n) => fold(n) !== fold(ctx.me || ""));
		if (!pool.length || pool.some((n) => fold(n) === fold(a[1]))) return null;
		const fix = closest(a[1], pool, fold);
		if (fix) return { text: fix + line.slice(a[1].length), reason: t("nobody here is called {nick}", { nick: a[1] }) };
	}
	return null;
}

/** Replace argument `i` of the command line, keeping everything else exactly as typed. */
function replaceArg(line, cmd, rest, i, value) {
	const parts = rest.split(/(\s+)/); // words and the spaces between them
	let n = -1;
	for (let k = 0; k < parts.length; k++) {
		if (!parts[k] || /^\s+$/.test(parts[k])) continue;
		if (++n === i) {
			parts[k] = value;
			break;
		}
	}
	return `/${cmd} ${parts.join("")}`;
}

const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1, -4) + s.slice(-4, -3).toUpperCase() + s.slice(-3);
