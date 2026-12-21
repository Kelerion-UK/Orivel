// Slash commands typed in the input box.
import { addonServiceAlias } from "./addons.js";

export const COMMANDS = {
	join: { args: "<#channel> [key]", help: "Join a channel" },
	part: { args: "[#channel] [reason]", help: "Leave a channel" },
	cycle: { args: "", help: "Part and rejoin the current channel" },
	msg: { args: "<target> <text>", help: "Send a private message" },
	query: { args: "<nick> [text]", help: "Open a private conversation" },
	me: { args: "<action>", help: "Send an action" },
	notice: { args: "<target> <text>", help: "Send a notice" },
	nick: { args: "<newnick>", help: "Change your nickname" },
	topic: { args: "[text]", help: "Show or set the channel topic" },
	kick: { args: "<nick> [reason]", help: "Kick someone from the channel" },
	ban: { args: "<nick|mask>", help: "Ban a user" },
	unban: { args: "<mask>", help: "Remove a ban" },
	op: { args: "<nick...>", help: "Give channel operator" },
	deop: { args: "<nick...>", help: "Take channel operator" },
	voice: { args: "<nick...>", help: "Give voice" },
	devoice: { args: "<nick...>", help: "Take voice" },
	mode: { args: "[target] <modes>", help: "Set modes" },
	invite: { args: "<nick> [#channel]", help: "Invite someone" },
	whois: { args: "<nick>", help: "Look up a user" },
	away: { args: "[message]", help: "Set yourself away" },
	back: { args: "", help: "Clear away status" },
	setname: { args: "<realname>", help: "Change your real name (IRCv3 setname)" },
	avatar: { args: "<url|clear>", help: "Set your avatar (IRCv3 metadata)" },
	displayname: { args: "<name|clear>", help: "Set your display name (IRCv3 metadata)" },
	meta: { args: "<key> [value]", help: "Set any metadata key on yourself" },
	chanmeta: { args: "<key> [value]", help: "Set metadata on the current channel" },
	ignore: { args: "<nick|mask>", help: "Ignore messages from a user" },
	unignore: { args: "<nick|mask>", help: "Stop ignoring" },
	monitor: { args: "<+|-> <nick>", help: "Track when a user is online" },
	list: { args: "[filter]", help: "Browse channels" },
	ctcp: { args: "<nick> <verb> [args]", help: "Send a CTCP request" },
	register: { args: "<email|*> <password>", help: "Register an account (draft/account-registration)" },
	verify: { args: "<account> <code>", help: "Verify account registration" },
	module: { args: "[server | -all]", help: "List the server's loaded modules (MODULE on UnrealIRCd, MODULES on InspIRCd)" },
	raw: { args: "<line>", help: "Send a raw IRC line" },
	quote: { args: "<line>", help: "Alias for /raw" },
	close: { args: "", help: "Close the current buffer" },
	notify: { args: "[-r] [nick]", help: "Notify list: be told when someone comes online. No nick lists it; -r removes" },
	connect: { args: "", help: "Connect this network" },
	disconnect: { args: "[message]", help: "Disconnect this network" },
	quit: { args: "[message]", help: "Disconnect this network" },
	clear: { args: "", help: "Clear the visible messages (client side)" },
	help: { args: "", help: "List commands" },
};

// The usual server-side aliases for services (UnrealIRCd's aliases/anope.conf, InspIRCd, Solanum…)
const SERVICE_ALIASES = {
	ns: "NickServ", nickserv: "NickServ",
	cs: "ChanServ", chanserv: "ChanServ",
	hs: "HostServ", hostserv: "HostServ",
	ms: "MemoServ", memoserv: "MemoServ",
	os: "OperServ", operserv: "OperServ",
	bs: "BotServ", botserv: "BotServ",
};

export function handleCommand(net, buf, input, opts = {}) {
	const m = /^\/(\S+)\s?([\s\S]*)$/.exec(input);
	if (!m) return false;
	const cmd = m[1].toLowerCase();
	const rest = m[2] || "";
	const args = rest.split(" ").filter(Boolean);
	const conn = net.conn;
	// opts.quiet: the sender doesn't expect the server to answer (custom modules that reply with
	// nothing), so don't label it and don't say "No reply from the server".
	const track = () => (opts.quiet ? null : net.trackRequest(input, buf));
	const connected = !!conn?.registered;
	const chan = buf?.type === "channel" ? buf.name : null;
	const need = (cond, err) => {
		if (!cond) net.info(err, "error", buf);
		return cond;
	};
	const notConnected = () =>
		`${net.config.name} isn't connected, so /${cmd} wasn't sent. Connect with /connect (or right-click the network → Connect)` +
		(net.config.autoconnect === false ? `. It's set not to connect automatically — turn on "Connect automatically" in the network's settings.` : ".");
	// Everything sent to the server for a typed command is tracked, so it always shows a result
	const raw = (command, params) => need(connected, notConnected()) && conn.raw(command, params, track());
	const modeOn = (mode, nicks) => {
		if (!need(chan, "Not in a channel") || !nicks.length) return;
		for (let i = 0; i < nicks.length; i += 4) {
			const batch = nicks.slice(i, i + 4);
			raw("MODE", [chan, mode[0] + mode[1].repeat(batch.length), ...batch]);
		}
	};

	// Same command, different spelling per IRCd: UnrealIRCd has MODULE, InspIRCd has MODULES.
	if (connected && (cmd === "modules" || cmd === "module")) {
		const ircd = String(net.ircdVersion || "").toLowerCase();
		const verb = ircd.includes("unreal") ? "MODULE" : ircd.includes("inspircd") ? "MODULES" : cmd.toUpperCase();
		conn.raw(verb, args, track());
		return true;
	}

	// Guests: commands that open a conversation respect the per-guest cap (see guestNewBufferError).
	const newBufferError = (name) => {
		const error = net.guestNewBufferError?.(name);
		if (error) net.info(error, "error", buf);
		return !!error;
	};

	switch (cmd) {
		case "j":
		case "join": {
			if (!need(args[0], "Usage: /join #channel [key]")) return true;
			let name = args[0];
			if (connected && !conn.isChannel(name)) name = "#" + name;
			if (newBufferError(name)) return true;
			const b = net.ensureBuffer(name, "channel");
			// The channel's password, remembered for rejoining (b.key is the window's own identity: never overwrite it)
			if (args[1]) {
				b.joinKey = args[1];
				net.config.buffers[b.key] = { ...(net.config.buffers[b.key] || {}), joinKey: args[1] };
				net.session.save();
			}
			raw("JOIN", args[1] ? [name, args[1]] : [name]);
			net.session.focus?.(b, opts.ws);
			return true;
		}
		case "part":
		case "leave": {
			let target = chan;
			let reason = rest;
			if (args[0] && connected && conn.isChannel(args[0])) {
				target = args[0];
				reason = args.slice(1).join(" ");
			}
			if (!need(target, "Usage: /part [#channel] [reason]")) return true;
			raw("PART", [target, net.session.partText?.(reason) || reason || "Leaving"]);
			return true;
		}
		case "cycle":
			if (!need(chan, "Not in a channel")) return true;
			raw("PART", [chan, "Cycling"]);
			raw("JOIN", [chan]);
			return true;
		case "msg":
		case "privmsg": {
			if (!need(args.length >= 2, "Usage: /msg <target> <text>")) return true;
			const text = rest.slice(rest.indexOf(args[0]) + args[0].length + 1);
			if (newBufferError(args[0])) return true;
			const b = connected && conn.isChannel(args[0]) ? net.ensureBuffer(args[0], "channel") : net.ensureBuffer(args[0], "query");
			net.sendMessage(b, text);
			return true;
		}
		case "q":
		case "query": {
			if (!need(args[0], "Usage: /query <nick> [text]")) return true;
			if (newBufferError(args[0])) return true;
			const b = net.ensureBuffer(args[0], "query");
			net.pushBuffer(b); // make sure this browser has the window before switching to it
			net.session.focus?.(b, opts.ws);
			if (connected) net.checkPresence(b);
			if (args.length > 1) net.sendMessage(b, args.slice(1).join(" "));
			return true;
		}
		case "me":
			if (!need(buf && buf.type !== "server", "Can't send actions here")) return true;
			net.sendMessage(buf, rest, { action: true, tempId: opts.tempId });
			return true;
		case "notice": {
			if (!need(args.length >= 2, "Usage: /notice <target> <text>")) return true;
			raw("NOTICE", [args[0], rest.slice(rest.indexOf(args[0]) + args[0].length + 1)]);
			return true;
		}
		case "nick":
			if (!need(args[0], "Usage: /nick <newnick>")) return true;
			if (!connected) {
				net.config.nick = args[0];
				net.session.save();
				net.pushNetwork();
				net.info(`You'll be ${args[0]} when ${net.config.name} connects`, "info", buf);
				return true;
			}
			net.endReclaim(); // you chose a nick: stop trying for the old one
			net.chosenNick = { nick: args[0], at: Date.now() };
			raw("NICK", [args[0]]);
			return true;
		case "topic":
			if (!need(chan, "Not in a channel")) return true;
			raw("TOPIC", rest ? [chan, rest] : [chan]);
			return true;
		case "kick":
			if (!need(chan && args[0], "Usage: /kick <nick> [reason]")) return true;
			raw("KICK", [chan, args[0], args.slice(1).join(" ") || args[0]]);
			return true;
		case "ban":
		case "unban": {
			if (!need(chan && args[0], `Usage: /${cmd} <nick|mask>`)) return true;
			let mask = args[0];
			if (!/[!@*]/.test(mask)) {
				const u = net.getUser(mask);
				mask = u?.host ? `*!*@${u.host}` : `${mask}!*@*`;
			}
			raw("MODE", [chan, cmd === "ban" ? "+b" : "-b", mask]);
			return true;
		}
		case "op":
			modeOn("+o", args);
			return true;
		case "deop":
			modeOn("-o", args);
			return true;
		case "voice":
			modeOn("+v", args);
			return true;
		case "devoice":
			modeOn("-v", args);
			return true;
		case "mode":
			if (args[0] && /^[+-]/.test(args[0]) && chan) raw("MODE", [chan, ...args]);
			else if (args.length) raw("MODE", args);
			else if (chan) raw("MODE", [chan]);
			return true;
		case "invite":
			if (!need(args[0] && (args[1] || chan), "Usage: /invite <nick> [#channel]")) return true;
			raw("INVITE", [args[0], args[1] || chan]);
			return true;
		case "w":
		case "whois": {
			if (!need(args[0], "Usage: /whois <nick>")) return true;
			if (net.session.guestAllow?.("whois", 20, 60_000) === false) return net.info("Too many lookups — wait a minute", "error", buf), true;
			// By default /whois opens a conversation with them and shows the details there.
			const target = args[0];
			if (net.session.settings.whoisOpensQuery !== false && connected && !conn.isChannel(target) && !net.isMe(target) && !/[*?,]/.test(target) && !net.guestNewBufferError?.(target)) {
				const existing = net.getBuffer(target);
				if (existing) net.session.focus?.(existing, opts.ws);
				// A new window only once the server says they're online: someone who has gone (say, a
				// nick from an old message) gets their WHOWAS record where you asked instead.
				else (net.whoisOpen ||= new Map()).set(net.fold(target), { from: buf, ws: opts.ws });
			}
			// The card goes to their DM window if there is one, else where you typed /whois (your own
			// nick, a channel when DMs aren't opened by /whois), not the server window (guests don't see that).
			if (buf && buf.type !== "server") (net.whoisFrom ||= new Map()).set(net.fold(target), buf);
			raw("WHOIS", [target, target]);
			return true;
		}
		case "whowas":
			// The card goes where you typed it (or their DM window), like /whois
			if (!args[0]) return net.info("Usage: /whowas <nick> [count]", "error", buf), true;
			if (buf && buf.type !== "server") (net.whowasFrom ||= new Map()).set(net.fold(args[0]), buf);
			raw("WHOWAS", args.slice(0, 2));
			return true;
		case "away":
			raw("AWAY", [rest || "Away"]);
			return true;
		case "back":
			raw("AWAY", []);
			return true;
		case "setname":
			if (!need(conn?.has("setname"), "This server doesn't support SETNAME")) return true;
			raw("SETNAME", [rest]);
			net.config.realname = rest;
			net.session.save();
			return true;
		case "avatar":
			if (!need(rest, "Usage: /avatar <url|clear>")) return true;
			metaSet(net, buf, "avatar", rest === "clear" ? "" : rest);
			return true;
		case "displayname":
			if (!need(rest, "Usage: /displayname <name|clear>")) return true;
			metaSet(net, buf, "display-name", rest === "clear" ? "" : rest);
			return true;
		case "meta":
			if (!need(args[0], "Usage: /meta <key> [value]")) return true;
			metaSet(net, buf, args[0], args.slice(1).join(" "));
			return true;
		case "chanmeta": {
			if (!need(chan && args[0], "Usage: /chanmeta <key> [value]")) return true;
			const value = args.slice(1).join(" ");
			if (net.setMetadata(args[0], value, chan)) net.info(value ? `Set ${args[0]} on ${chan} to ${value}` : `Cleared ${args[0]} on ${chan}`, "info", buf);
			else net.info(`${net.config.name} doesn't support channel metadata (IRCv3 metadata), so nothing was set`, "error", buf);
			return true;
		}
		case "ignore":
			if (!args[0]) {
				net.info(net.config.ignores.length ? "Ignoring: " + net.config.ignores.join(", ") : "Ignore list is empty", "info", buf);
				return true;
			}
			if (!net.config.ignores.some((i) => net.fold(i) === net.fold(args[0]))) net.config.ignores.push(args[0]);
			net.compileIgnores();
			net.session.save();
			net.pushNetwork(); // menus and Settings → Privacy show who's ignored
			net.info(`Now ignoring ${args[0]}`, "info", buf);
			return true;
		case "unignore":
			if (!need(args[0], "Usage: /unignore <nick|mask>")) return true;
			if (!net.config.ignores.some((i) => net.fold(i) === net.fold(args[0]))) {
				net.info(`${args[0]} isn't on your ignore list` + (net.config.ignores.length ? ` (it has: ${net.config.ignores.join(", ")})` : ""), "info", buf);
				return true;
			}
			net.config.ignores = net.config.ignores.filter((i) => net.fold(i) !== net.fold(args[0]));
			net.compileIgnores();
			net.session.save();
			net.pushNetwork();
			net.info(`No longer ignoring ${args[0]}`, "info", buf);
			return true;
		case "notify": {
			// mIRC style: /notify (list), /notify <nick> (add), /notify -r <nick> (remove)
			const remove = args[0] === "-r";
			const nick = remove ? args[1] : args[0];
			if (!nick) {
				if (net.session.guest && !net.guestAccount()) return net.info("Log in to your registered nickname to keep a notify list (its password when joining, or /msg NickServ IDENTIFY <password>)", "info", buf), true;
				const list = net.notifyList;
				if (!list.length) return net.info("Your notify list is empty. Add someone with /notify <nick>, or right-click them → Add to notify list", "info", buf), true;
				const users = list.map((n) => ({ n, on: net.getUser(n)?.online }));
				const fmt = (xs) => xs.map((x) => x.n).join(", ") || "nobody";
				net.info(`Notify list (${list.length}) — online: ${fmt(users.filter((x) => x.on === true))} · offline: ${fmt(users.filter((x) => x.on === false))}` + (users.some((x) => x.on == null) ? ` · not known yet: ${fmt(users.filter((x) => x.on == null))}` : ""), "info", buf);
				return true;
			}
			const err = remove ? net.notifyRemove(nick) : net.notifyAdd(nick);
			if (err) return net.info(err, "error", buf), true;
			if (remove) net.info(`Removed ${nick} from your notify list`, "info", buf);
			else net.info(conn?.isupport.has("MONITOR") ? `Added ${nick} to your notify list — you'll be told when they come online or go offline` : `Added ${nick} to your notify list, but this server doesn't support MONITOR, so ${net.session.server?.appName?.() || "Orivel"} can't watch for them`, "info", buf);
			return true;
		}
		case "monitor":
			if (!need(conn?.isupport.has("MONITOR"), "This server doesn't support MONITOR")) return true;
			raw("MONITOR", args.length >= 2 ? [args[0], args.slice(1).join(",")] : ["L"]);
			return true;
		case "list":
			net.listChannels(rest);
			return true;
		case "ctcp":
			if (!need(args.length >= 2, "Usage: /ctcp <nick> <verb> [args]")) return true;
			if (!need(connected, notConnected())) return true;
			conn.raw("PRIVMSG", [args[0], `\x01${args[1].toUpperCase()}${args.length > 2 ? " " + args.slice(2).join(" ") : ""}\x01`]);
			net.expectCtcpReply(args[0], args[1].toUpperCase(), args.slice(2).join(" "), buf);
			net.info(`Sent CTCP ${args[1].toUpperCase()} to ${args[0]} — any answer will appear here`, "info", buf);
			return true;
		case "register":
			if (!need(args.length >= 2, "Usage: /register <email|*> <password>")) return true;
			raw("REGISTER", [net.nick, args[0], args[1]]);
			return true;
		case "verify":
			if (!need(args.length >= 2, "Usage: /verify <account> <code>")) return true;
			raw("VERIFY", [args[0], args[1]]);
			return true;
		case "raw":
		case "quote":
			if (!need(rest, "Usage: /raw <line>")) return true;
			if (need(connected || /^(CAP|NICK|USER|PASS)\b/i.test(rest), notConnected())) {
				const parts = rest.split(" :");
				const head = parts.shift().split(" ").filter(Boolean);
				const trailing = parts.length ? parts.join(" :") : undefined;
				// Guests always leave with the configured text (never their own), so send these the normal way.
				if (net.session.guest && /^(QUIT|PART)$/i.test(head[0] || "")) {
					if (/^QUIT$/i.test(head[0])) net.disconnect();
					else if (need(head[1] || chan, "Usage: PART <#channel>")) raw("PART", [head[1] || chan, net.session.partText()]);
					return true;
				}
				conn.raw(head[0], trailing !== undefined ? [...head.slice(1), trailing] : head.slice(1), connected ? track() : null);
			}
			return true;
		case "close":
			if (!buf || buf.type === "server") {
				net.info("The server window can't be closed. To remove the network, use its settings; to go offline, /disconnect", "info", buf);
				return true;
			}
			if (buf.type === "channel" && buf.joined) raw("PART", [buf.name, net.session.partText?.() || "Leaving"]);
			net.removeBuffer(buf);
			return true;
		case "connect": {
			if (connected) {
				net.info(`${net.config.name} is already connected`, "info", buf);
				return true;
			}
			const error = net.session.connectNetwork ? net.session.connectNetwork(net) : (net.connect(), null);
			if (error) net.info(error, "error", buf);
			return true;
		}
		case "disconnect":
		case "quit":
			net.disconnect(net.session.guest ? undefined : rest);
			return true;
		case "help":
			net.info(
				"Commands: " + Object.entries(COMMANDS).map(([k, v]) => `/${k} ${v.args}`.trim()).join(" · "),
				"info",
				buf,
			);
			return true;
		default:
			// Unknown: pass through as a raw command (like most clients)
			if (connected) {
				// /ns, /cs… are the IRC server's aliases for services: show the answers in this window
				const service = SERVICE_ALIASES[cmd] || addonServiceAlias(cmd);
				if (service) net.expectServiceReplies?.(service, buf);
				const parts = rest.split(" :");
				const head = parts.shift().split(" ").filter(Boolean);
				conn.raw(cmd.toUpperCase(), parts.length ? [...head, parts.join(" :")] : head, track());
			} else net.info(notConnected(), "error", buf);
			return true;
	}
}

function metaSet(net, buf, key, value) {
	const sent = net.setMetadata(key, value);
	if (!sent) net.info(`Saved ${key}; it will be published when connected to a server with IRCv3 metadata support.`, "info", buf);
	else net.info(value ? `Set ${key} to ${value}` : `Cleared ${key}`, "info", buf);
}
