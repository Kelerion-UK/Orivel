#!/usr/bin/env node
// `npm run demo` — starts a throwaway, scripted IRCv3 network plus Orivel with a demo account,
// so you can try the UI, avatars, reactions and themes without connecting to a real network.
// Login: demo / demo   (data lives in a temp dir and is discarded)
import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { parse } from "../server/irc/parser.js";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";

process.removeAllListeners("warning");
const ORIVEL_PORT = parseInt(process.env.PORT || "9000", 10);
const S = ":demo.orivel.chat";

// ---------- avatar image server ----------
const AVATAR_COLORS = { alice: ["#ff7eb3", "#ff758c"], carol: ["#43e97b", "#38f9d7"], histbot: ["#667eea", "#764ba2"], orivel: ["#8b7cff", "#3fd0c9"], frank: ["#f6d365", "#fda085"] };
const FACES = { alice: "🦊", carol: "🌵", histbot: "🤖", orivel: "✨", frank: "🐙" };
const avatarSrv = http.createServer((req, res) => {
	const name = (req.url.match(/\/avatar\/(\w+)/) || [])[1];
	if (!name || !AVATAR_COLORS[name]) return res.writeHead(404).end();
	const [a, b] = AVATAR_COLORS[name];
	res.writeHead(200, { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=3600" });
	res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><text x="32" y="44" font-size="32" text-anchor="middle">${FACES[name]}</text></svg>`);
});
await new Promise((r) => avatarSrv.listen(0, "127.0.0.1", r));
const AV = (n) => `http://127.0.0.1:${avatarSrv.address().port}/avatar/${n}`;

// ---------- the fake network ----------
const PEOPLE = {
	alice: { user: "alice", host: "wonder.land", account: "alice", real: "Alice Liddell", meta: { avatar: AV("alice"), "display-name": "Alice", pronouns: "she/her", status: "🎧 shipping things" } },
	bob: { user: "uid12345", host: "id-12345.highgate.irccloud.com", account: "bob", real: "Bob (IRCCloud)", meta: {} },
	carol: { user: "carol", host: "desert.example", account: "carol", real: "Carol", meta: { avatar: AV("carol"), "display-name": "Carol ✨", pronouns: "they/them", color: "#43e97b" } },
	dave: { user: "~dave", host: "203.0.113.9", account: null, real: "dave", meta: {} },
	eve: { user: "eve", host: "listening.post", account: "eve", real: "Eve", meta: {}, away: "Lunch 🍜" },
	frank: { user: "frank", host: "deep.sea", account: "frank", real: "Frank", meta: { avatar: AV("frank"), "display-name": "Frank the Octopus" } },
	HistBot: { user: "bot", host: "services.demo", account: "HistBot", real: "History bot", meta: { avatar: AV("histbot") }, bot: true },
};
const mask = (n) => (PEOPLE[n] ? `${n}!${PEOPLE[n].user}@${PEOPLE[n].host}` : `${n}!${n.toLowerCase()}@visitor.demo`); // walk-ons (joins/leaves in history) need no entry
const CHANNELS = {
	"#orivel": { topic: "Welcome to \x02Orivel\x02 — a modern IRCv3 client · avatars, reactions, replies, themes · https://ircv3.net", members: { alice: "o", carol: "v", bob: "", dave: "", eve: "", frank: "", HistBot: "v" }, avatar: AV("orivel") },
	"#ircv3": { topic: "Discussing IRCv3 specs: metadata-2, chathistory, read-marker, multiline…", members: { alice: "", carol: "o", frank: "" } },
};

let seq = 0;
const mid = () => "demo" + (++seq).toString(36) + crypto.randomBytes(3).toString("hex");
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

const historyCache = new Map();
function historyFor(chan) {
	if (!historyCache.has(chan)) historyCache.set(chan, buildHistory(chan));
	return historyCache.get(chan);
}
function buildHistory(chan) {
	if (chan === "#orivel") {
		const m1 = mid(), m2 = mid(), m3 = mid(), m4 = mid(), m5 = mid(), m6 = mid(), m7 = mid();
		return [
			[ago(185), "HistBot", `PRIVMSG #orivel :Good morning! Today's daily IRCv3 fact: draft/metadata-2 lets you set an avatar with METADATA * SET avatar <url>`, m1],
			[ago(62), "alice", "PRIVMSG #orivel :has anyone tried the new theme editor yet? 🎨", m2],
			[ago(61), "carol", "PRIVMSG #orivel :yes! I made a desert theme — the palette generator from a single hue is great", m3],
			[ago(60), "bob", `PRIVMSG #orivel :I'm on IRCCloud and my avatar shows up here too 😄`, m4],
			[ago(59), "frank", `@+draft/reply=${m4} PRIVMSG #orivel :that's the IRCCloud uid → avatar-redirect mapping, neat`, m5],
			[ago(58), "alice", `@+draft/react=🎉;+draft/reply=${m4} TAGMSG #orivel`],
			[ago(58), "carol", `@+draft/react=🎉;+draft/reply=${m4} TAGMSG #orivel`],
			[ago(57), "frank", `@+draft/react=👀;+draft/reply=${m3} TAGMSG #orivel`],
			[ago(40), "dave", "PRIVMSG #orivel :what does it do that a plain IRC client doesn't?", m6],
			[ago(39), "alice", `@+draft/reply=${m6} PRIVMSG #orivel :reactions, replies, typing, read markers that sync, multiline, server-side history via chathistory, message deletion…`, m7],
			[ago(39), "dave", `@+draft/react=❤️;+draft/reply=${m7} TAGMSG #orivel`],
			[ago(12), "carol", "PRIVMSG #orivel :\x0303green\x03, \x02bold\x02, \x1Ditalic\x1D and \x11monospace\x11 formatting all render too", mid()],
			// a few comings and goings: grouped into one "→ … joined   ← … left" line
			[ago(9), "gina", "JOIN #orivel"],
			[ago(9), "hank", "JOIN #orivel"],
			[ago(8), "ivan", "PART #orivel :off to bed"],
			[ago(8), "judy", "JOIN #orivel"],
			[ago(7), "kyle", "JOIN #orivel"],
			[ago(3), "eve", "PRIVMSG #orivel :brb, lunch", mid()],
		];
	}
	if (chan === "#ircv3") {
		return [
			[ago(300), "carol", "PRIVMSG #ircv3 :metadata-2 ratification when? 👀", mid()],
			[ago(299), "frank", "PRIVMSG #ircv3 :Ergo and UnrealIRCd already speak it, so clients can start using it today", mid()],
		];
	}
	if (chan === "alice") {
		return [
			[ago(90), "alice", "PRIVMSG demo :hey! did you get my theme file?", mid()],
			[ago(30), "alice", "PRIVMSG demo :it's called Sakura Night — import it from Settings → Themes", mid()],
		];
	}
	return [];
}

const ircd = net.createServer((sock) => {
	let nick = "demo";
	const w = (l) => sock.write(l + "\r\n");
	let buf = "";
	sock.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) !== -1) {
			const line = buf.slice(0, i).replace(/\r$/, "");
			buf = buf.slice(i + 1);
			const m = parse(line);
			if (m) handle(m);
		}
	});
	sock.on("error", () => {});
	const me = () => `${nick}!demo@orivel.local`;
	const t = () => `time=${new Date().toISOString()}`;

	function handle(m) {
		const p = m.params;
		const label = m.tags.label ? `;label=${m.tags.label}` : "";
		switch (m.command) {
			case "CAP":
				if (p[0] === "LS")
					w(`${S} CAP * LS :account-notify account-tag away-notify batch cap-notify chghost echo-message extended-join invite-notify labeled-response message-tags multi-prefix server-time setname userhost-in-names draft/chathistory draft/read-marker draft/message-redaction draft/multiline=max-bytes=4096,max-lines=24 draft/channel-rename draft/metadata-2=before-connect,max-subs=50,max-keys=20`);
				else if (p[0] === "REQ") w(`${S} CAP * ACK :${p[1]}`);
				else if (p[0] === "END") {
					w(`${S} 001 ${nick} :Welcome to the Orivel demo network, ${nick}`);
					w(`${S} 004 ${nick} demo.orivel.chat UnrealIRCd-6.1.8-orivel-demo iowrsxzdHtIDZRqpWGTSB lvhopsmntikraqbeIHzMQNRTOVKDdGLPZSCcf`);
					w(`${S} 005 ${nick} CASEMAPPING=rfc1459 CHANTYPES=# PREFIX=(ohv)@%+ CHANMODES=beI,k,l,imnst EXTBAN=~,acfjmnpqrtCGOST MONITOR=100 WHOX BOT=B CHATHISTORY=100 NETWORK=OrivelDemo :are supported`);
					w(`${S} 375 ${nick} :- demo.orivel.chat Message of the Day -`);
					w(`${S} 372 ${nick} :- This is a scripted IRCv3 server for trying Orivel. Try /oper demo demo`);
					w(`${S} 372 ${nick} :- Nothing you type leaves your machine.`);
					w(`${S} 376 ${nick} :End of MOTD`);
				}
				break;
			case "NICK":
				nick = p[0];
				break;
			case "MONITOR": {
				// The demo's people are online, anyone else offline; "latecomer" comes online 15 s after
				// being watched (to try the notify list: /notify latecomer)
				if (p[0] !== "+") break;
				for (const n of String(p[1] || "").split(",").filter(Boolean)) {
					if (PEOPLE[n]) w(`${S} 730 ${nick} :${mask(n)}`);
					else w(`${S} 731 ${nick} :${n}`);
					if (n.toLowerCase() === "latecomer") timers.push(setTimeout(() => w(`${S} 730 ${nick} :latecomer!late@visitor.demo`), 15000));
				}
				break;
			}
			case "PING":
				w(`${S} PONG ${S.slice(1)} :${p[0]}`);
				break;
			case "JOIN":
				for (const chan of p[0].split(",")) {
					const c = CHANNELS[chan.toLowerCase()];
					w(`@${t()} :${me()} JOIN ${chan} demo :Demo User`);
					if (!c) {
						w(`${S} 353 ${nick} = ${chan} :@${me()}`);
						w(`${S} 366 ${nick} ${chan} :End of /NAMES list.`);
						continue;
					}
					w(`${S} 332 ${nick} ${chan} :${c.topic}`);
					w(`${S} 333 ${nick} ${chan} alice ${Math.floor(Date.now() / 1000) - 86400}`);
					const syms = Object.entries(c.members).map(([n, mo]) => (mo.includes("o") ? "@" : mo.includes("v") ? "+" : "") + mask(n));
					w(`${S} 353 ${nick} = ${chan} :${chan === "#orivel" ? "@" : ""}${me()} ${syms.join(" ")}`);
					w(`${S} 366 ${nick} ${chan} :End of /NAMES list.`);
					if (c.avatar) w(`${S} METADATA ${chan} avatar * :${c.avatar}`);
					for (const n of Object.keys(c.members)) for (const [k, v] of Object.entries(PEOPLE[n].meta)) w(`${S} METADATA ${n} ${k} * :${v}`);
				}
				break;
			case "WHO": {
				const c = CHANNELS[(p[0] || "").toLowerCase()];
				if (c) for (const n of Object.keys(c.members)) {
					const u = PEOPLE[n];
					const flags = (u.away ? "G" : "H") + (u.bot ? "B" : "");
					w(`${S} 354 ${nick} 042 ${p[0]} ${u.user} ${u.host} ${n} ${flags} ${u.account || "0"} :${u.real}`);
				}
				w(`${S} 315 ${nick} ${p[0]} :End of WHO`);
				break;
			}
			case "MODE":
				if (CHANNELS[(p[0] || "").toLowerCase()] && p.length === 1) w(`${S} 324 ${nick} ${p[0]} +nt`);
				else if (p[0]?.startsWith("#") && p.length === 2 && /^\+[beI]$/.test(p[1])) {
					// a list asked for by the channel settings window
					const [item, end] = { "+b": ["367", "368"], "+e": ["348", "349"], "+I": ["346", "347"] }[p[1]];
					if (p[1] === "+b") w(`${S} ${item} ${nick} ${p[0]} *!*@spam.example alice 1700000000`);
					w(`${S} ${end} ${nick} ${p[0]} :End of list`);
				} else if (p[0]?.startsWith("#") && p.length > 1) w(`@${t()} :${me()} MODE ${p.join(" ")}`);
				else if (p[0] === nick && p.length === 1) w(`${S} 221 ${nick} ${sock.oper ? "+iowx" : "+iwx"}`);
				break;
			case "KICK":
				w(`@${t()} :${me()} KICK ${p[0]} ${p[1]} :${p[2] || p[1]}`);
				break;
			case "OPER":
				sock.oper = true;
				w(`${S} 381 ${nick} :You are now an IRC Operator (demo — try right-clicking a nick)`);
				w(`:${nick} MODE ${nick} :+o`);
				break;
			case "KILL":
			case "GLINE":
			case "KLINE":
			case "ZLINE":
			case "SHUN":
			case "SAJOIN":
			case "SAPART":
			case "SVSNICK":
			case "CHGHOST":
				w(`${S} NOTICE ${nick} :*** [demo] ${m.command} ${p.join(" ")} — accepted (nothing really happens on the demo network)`);
				break;
			case "CHATHISTORY": {
				const target = p[1];
				if (p[0] === "TARGETS") {
					w(`${S} BATCH +t draft/chathistory-targets`);
					w(`@batch=t ${S} CHATHISTORY TARGETS alice ${ago(30)}`);
					w(`${S} BATCH -t`);
					break;
				}
				const ref = "h" + mid();
				w(`${S} BATCH +${ref} chathistory ${target}`);
				if (p[0] === "LATEST" && p[2] === "*") {
					for (const [time, from, rest, id] of historyFor(target.toLowerCase())) {
						const tagsIn = rest.startsWith("@") ? rest.slice(1, rest.indexOf(" ")) + ";" : "";
						const body = rest.startsWith("@") ? rest.slice(rest.indexOf(" ") + 1) : rest;
						w(`@batch=${ref};${tagsIn}time=${time}${id ? ";msgid=" + id : ""} :${mask(from)} ${body}`);
					}
				}
				w(`${S} BATCH -${ref}`);
				break;
			}
			case "PRIVMSG":
			case "NOTICE": {
				if (m.tags.batch) break; // part of a multiline batch
				const id = mid();
				const tags = Object.entries(m.tags).filter(([k]) => k.startsWith("+")).map(([k, v]) => (v ? `${k}=${v}` : k));
				w(`@${t()};msgid=${id}${label}${tags.length ? ";" + tags.join(";") : ""} :${me()} ${m.command} ${p[0]} :${p[1]}`);
				if (/^alice$/i.test(p[0])) botReply("alice", "demo", ["typing…", "Got it! 🙌", "Try /avatar https://… to set your avatar, or upload one in Settings → Profile."]);
				else if (/orivel|hello|hi\b/i.test(p[1]) && p[0].toLowerCase() === "#orivel") botReply("carol", "#orivel", ["", `hey ${nick}! 👋`]);
				break;
			}
			case "BATCH":
				// multiline from the client: echo it back as one batch
				if (p[0]?.startsWith("+")) {
					sock.ml = { ref: p[0].slice(1), target: p[2], lines: [], tags: m.tags };
				} else if (sock.ml) {
					const id = mid();
					const l = sock.ml.tags.label ? `;label=${sock.ml.tags.label}` : "";
					w(`@${t()};msgid=${id}${l} :${me()} BATCH +e${id} draft/multiline ${sock.ml.target}`);
					for (const [txt, concat] of sock.ml.lines) w(`@batch=e${id}${concat ? ";draft/multiline-concat" : ""} :${me()} PRIVMSG ${sock.ml.target} :${txt}`);
					w(`${S} BATCH -e${id}`);
					sock.ml = null;
				}
				break;
			case "TAGMSG": {
				const tags = Object.entries(m.tags).filter(([k]) => k.startsWith("+")).map(([k, v]) => (v ? `${k}=${v}` : k));
				// DEMO_DROP_REACT=1 behaves like UnrealIRCd without third/react: reactions vanish
				if (process.env.DEMO_DROP_REACT && m.tags["+draft/react"]) break;
				if (!m.tags["+typing"]) w(`@${t()}${label};${tags.join(";")} :${me()} TAGMSG ${p[0]}`);
				break;
			}
			case "REDACT":
				w(`@${t()}${label} :${me()} REDACT ${p.join(" ")}`);
				break;
			case "METADATA":
				if (p[1] === "SET") w(`${S} 761 ${nick} ${p[0]} ${p[2]} * :${p[3] ?? ""}`);
				if (p[1] === "SUB") w(`${S} 770 ${nick} ${p.slice(2).join(" ")}`);
				break;
			case "MARKREAD":
				if (p[1]) w(`${S} MARKREAD ${p[0]} ${p[1]}`);
				break;
			case "WHOIS": {
				const n = Object.keys(PEOPLE).find((x) => x.toLowerCase() === (p[0] || "").toLowerCase());
				if (!n) {
					w(`${S} 401 ${nick} ${p[0]} :No such nick`);
					break;
				}
				const u = PEOPLE[n];
				w(`${S} 311 ${nick} ${n} ${u.user} ${u.host} * :${u.real}`);
				w(`${S} 319 ${nick} ${n} :${Object.entries(CHANNELS).filter(([, c]) => n in c.members).map(([k, c]) => (c.members[n].includes("o") ? "@" : "") + k).join(" ")}`);
				w(`${S} 312 ${nick} ${n} demo.orivel.chat :Orivel demo server`);
				if (u.account) w(`${S} 330 ${nick} ${n} ${u.account} :is logged in as`);
				if (n === "alice") w(`${S} 301 ${nick} ${n} :grabbing coffee ☕`);
				if (sock.oper) {
					// what an IRC operator sees on UnrealIRCd
					w(`${S} 378 ${nick} ${n} :is connecting from *@cpc1-brig.cable.example.net 172.115.93.47`);
					w(`${S} 379 ${nick} ${n} :is using modes +iwxz +cFkqsv`);
					w(`${S} 313 ${nick} ${n} :is a Network Administrator`);
					w(`${S} 344 ${nick} ${n} GB :is connecting from United Kingdom`);
					w(`${S} 569 ${nick} ${n} 5089 :is connecting from AS5089 [Virgin Media]`);
					w(`${S} 276 ${nick} ${n} :has client certificate fingerprint 3b2a91c4d7e05f6182a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809`);
				}
				w(`${S} 671 ${nick} ${n} :is using a secure connection`);
				w(`${S} 317 ${nick} ${n} 93784 ${Math.floor(Date.now() / 1000) - 3 * 86400 - 5 * 3600} :seconds idle, signon time`);
				w(`${S} 318 ${nick} ${n} :End of /WHOIS list.`);
				break;
			}
			case "LIST":
				w(`${S} 321 ${nick} Channel :Users  Name`);
				w(`${S} 322 ${nick} #orivel 8 :${CHANNELS["#orivel"].topic}`);
				w(`${S} 322 ${nick} #ircv3 4 :${CHANNELS["#ircv3"].topic}`);
				w(`${S} 322 ${nick} #themes 3 :Share your Orivel themes (export → JSON)`);
				w(`${S} 322 ${nick} #random 12 :Anything goes`);
				w(`${S} 323 ${nick} :End of /LIST`);
				break;
			case "AWAY":
				w(p[0] ? `${S} 306 ${nick} :You have been marked as being away` : `${S} 305 ${nick} :You are no longer marked as being away`);
				break;
			case "QUIT":
				sock.end();
				break;
		}
		if (m.tags.batch && sock.ml && m.command === "PRIVMSG") sock.ml.lines.push([p[1], "draft/multiline-concat" in m.tags]);
	}

	function botReply(from, target, lines) {
		let delay = 700;
		w(`@+typing=active :${mask(from)} TAGMSG ${target === "demo" ? nick : target}`);
		for (const l of lines) {
			if (!l || l === "typing…") continue;
			delay += 1400;
			setTimeout(() => w(`@${t()};msgid=${mid()} :${mask(from)} PRIVMSG ${target === "demo" ? nick : target} :${l}`), delay);
		}
	}

	// ambient life in #orivel
	const timers = [];
	// DEMO_FLOOD=<per second>: a steady stream of lines into #ircv3 (in the background) and #orivel, like a busy
	// opers' channel, to measure how the page copes with constant traffic
	const flood = parseInt(process.env.DEMO_FLOOD, 10) || 0;
	if (flood > 0) {
		let n = 0;
		const iv = setInterval(() => {
			n++;
			const chan = n % 3 ? "#ircv3" : "#orivel";
			w(`@${t()};msgid=${mid()} :${mask("bob")} PRIVMSG ${chan} :flood line ${n}: someone joined #somewhere from 203.0.113.${n % 250} https://example.com/${n} 😂`);
		}, 1000 / flood);
		sock.on("close", () => clearInterval(iv));
	}
	timers.push(setTimeout(() => w(`@+typing=active :${mask("frank")} TAGMSG #orivel`), 4000));
	timers.push(setTimeout(() => w(`@${t()};msgid=${mid()} :${mask("frank")} PRIVMSG #orivel :${nick}: welcome! right-click a conversation to pin or mute it 📌`), 9000));
	// a DM from a stranger with a link: its preview waits for a click (loading it would tell them you'd seen it)
	timers.push(setTimeout(() => w(`@${t()};msgid=${mid()} :${mask("stranger")} PRIVMSG ${nick} :hi! have a look at https://example.com/hello`), 6000));
	sock.on("close", () => timers.forEach(clearTimeout));
});
await new Promise((r) => ircd.listen(0, "127.0.0.1", r));
const IRC_PORT = ircd.address().port;

// ---------- Orivel with a demo account ----------
const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-demo-"));
process.env.ORIVEL_HOME = home;
fs.mkdirSync(path.join(home, "users"), { recursive: true });
fs.writeFileSync(
	path.join(home, "users", "demo.json"),
	JSON.stringify({
		password: hashPassword("demo"),
		settings: {},
		networks: [
			{ name: "Orivel Demo", host: "127.0.0.1", port: IRC_PORT, tls: false, nick: "demo", autojoin: ["#orivel", "#ircv3"], queries: ["alice"], metadata: { avatar: "", "display-name": "Demo User" } },
			// DEMO_NETWORKS=3 adds more connections to the same demo server (to try rearranging them)
			...["Second Net", "Third Net"].slice(0, Math.max(0, (parseInt(process.env.DEMO_NETWORKS, 10) || 1) - 1)).map((name, i) => ({ name, host: "127.0.0.1", port: IRC_PORT, tls: false, nick: "demo" + (i + 2), autojoin: ["#orivel"] })),
		],
	}),
);
const config = { ...loadConfig(home), allowPrivateServers: true, port: ORIVEL_PORT, host: process.env.HOST || "127.0.0.1", prefetch: { enabled: process.env.DEMO_PREFETCH !== "0", proxyImages: true, maxSizeMB: 50, allowPrivateAddresses: true }, layouts: process.env.DEMO_LAYOUTS !== "0", ...(process.env.DEMO_NAME ? { name: process.env.DEMO_NAME } : {}), ...(process.env.DEMO_CALLS ? { voiceNotes: true, calls: { enabled: true, video: true, turn: { urls: ["turn:127.0.0.1:3478"], secret: "demo-secret-demo-secret-demo-secret" } } } : {}) };
const server = new OrivelServer(config);
const addr = await server.listen();
console.log(`\n  Orivel demo running → http://${addr.address === "0.0.0.0" ? "localhost" : addr.address}:${addr.port}\n  Sign in with  demo / demo\n  (demo IRC server: 127.0.0.1:${IRC_PORT}, plain text — add it again to try two connections)\n`);

const stop = async () => {
	await server.close();
	ircd.close();
	avatarSrv.close();
	fs.rmSync(home, { recursive: true, force: true });
	process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
if (process.env.DEMO_TIMEOUT) setTimeout(stop, parseInt(process.env.DEMO_TIMEOUT, 10) * 1000);
