// Import chat history from The Lounge (https://thelounge.chat) into Orivel.
//
// Reads, for one Lounge user:
//   <thelounge>/users/<user>.json          networks (host, nick, channels, uuid…)
//   <thelounge>/logs/<user>/<net>-<id>/*.log   text logs (current and legacy formats)
//   <thelounge>/logs/<user>.sqlite3        SQLite message store (richer: self/highlight/msgid)
// Both log sources are merged and de-duplicated, mapped onto Orivel networks
// (matched by host/name, or created from the Lounge config), and written into
// Orivel's message store. Message ids are deterministic, so re-running is safe.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { makeCasefold } from "../irc/parser.js";
import { MessageStore } from "../storage.js";
import { globToRegExp } from "../util.js";

const fold = makeCasefold("rfc1459");
const CHANTYPES = "#&+!";
const KEEP_TYPES = new Set(["message", "action", "notice", "join", "part", "quit", "kick", "nick", "mode", "topic", "invite", "chghost"]);

// ---------- SQLite access that coexists with a running The Lounge ----------
// The Lounge writes with exclusive transactions and no busy timeout, so we
// (a) wait instead of failing when it holds the lock, and (b) read in small
// pages so we never hold a lock long enough to make *its* writes fail.

const PAGE = 2000;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withRetry(fn, { tries = 240, delay = 500 } = {}) {
	for (let i = 0; ; i++) {
		try {
			return fn();
		} catch (e) {
			if (i >= tries || !/database is locked|SQLITE_BUSY|database table is locked/i.test(e.message)) throw e;
			sleepSync(delay);
		}
	}
}

/** Choose a paging strategy that uses The Lounge's indexes (old and new schemas). */
export function pagingPlan(db) {
	const indexes = db.prepare("PRAGMA index_list(messages)").all();
	const hasTimeIndex = indexes.some((ix) => {
		const cols = db.prepare(`PRAGMA index_info("${ix.name.replace(/"/g, '""')}")`).all().sort((a, b) => a.seqno - b.seqno).map((c) => c.name);
		return cols[0] === "network" && cols[1] === "channel" && cols[2] === "time";
	});
	return hasTimeIndex ? "time" : "rowid";
}

/** Yield all rows for one channel, PAGE rows per short read. */
export function* pagedRows(db, plan, msgidCol, network, channel) {
	const cols = `rowid AS rid, msg, type, time, ${msgidCol}`;
	const stmt =
		plan === "time"
			? db.prepare(`SELECT ${cols} FROM messages WHERE network = ? AND channel = ? AND (time > ? OR (time = ? AND rowid > ?)) ORDER BY time, rowid LIMIT ${PAGE}`)
			: db.prepare(`SELECT ${cols} FROM messages WHERE network = ? AND channel = ? AND rowid > ? ORDER BY rowid LIMIT ${PAGE}`);
	let lastTime = -Infinity;
	let lastRid = -1;
	for (;;) {
		const rows = withRetry(() => (plan === "time" ? stmt.all(network, channel, lastTime, lastTime, lastRid) : stmt.all(network, channel, lastRid)));
		if (!rows.length) return;
		for (const r of rows) yield r;
		const tail = rows[rows.length - 1];
		lastTime = Number(tail.time);
		lastRid = Number(tail.rid);
		if (rows.length < PAGE) return;
	}
}

// ---------- privilege helpers (read The Lounge as root, write Orivel as the service user) ----------

export function makePrivs(serviceUser) {
	const canSwitch = serviceUser && typeof process.getuid === "function" && process.getuid() === 0;
	return {
		active: canSwitch,
		asReader(fn) {
			if (!canSwitch) return fn();
			process.seteuid(0);
			process.setegid(0);
			try {
				return fn();
			} finally {
				process.setegid(serviceUser);
				process.seteuid(serviceUser);
			}
		},
		start() {
			if (canSwitch) {
				process.setegid(serviceUser);
				process.seteuid(serviceUser);
			}
		},
	};
}

// ---------- The Lounge naming rules (mirrors server/plugins/messageStorage/text.ts) ----------

function cleanFilename(name) {
	// filenamify replaces reserved characters with "_", then The Lounge lowercases
	return name
		.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
		.replace(/^\.+$/, "_")
		.toLowerCase();
}

export function loungeFolderName(net) {
	const n = cleanFilename(String(net.name || "").substring(0, 23).replace(/ /g, "-"));
	return `${n}-${String(net.uuid || "").substring(n.length + 1)}`;
}

// ---------- text log parsing ----------

const TS = /^\[([^\]]+)\] (.*)$/;

function parseTime(s, tzOffsetMin) {
	if (/^\d{4}-\d\d-\d\dT/.test(s)) return Date.parse(s);
	// legacy "YYYY-MM-DD HH:mm:ss" (The Lounge 2.x, logs.timezone)
	const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(s);
	if (!m) return NaN;
	return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - tzOffsetMin * 60_000;
}

const stripMode = (n) => n.replace(/^[~&@%+!]+/, "");

function splitMask(mask) {
	const at = mask.lastIndexOf("@");
	return at === -1 ? {} : { user: mask.slice(0, at), host: mask.slice(at + 1) };
}

/** Parse one text log line body (after the timestamp) into an Orivel-shaped message. */
export function parseLine(body) {
	let m;
	if ((m = /^<([^>]+)> ?([\s\S]*)$/.exec(body))) return { type: "message", nick: stripMode(m[1]), text: m[2] };
	if ((m = /^-([^\s-][^-]*)- ?([\s\S]*)$/.exec(body))) return { type: "notice", nick: stripMode(m[1]), text: m[2] };
	if (body.startsWith("*** ")) {
		const b = body.slice(4);
		if ((m = /^(\S+) \(([^)]*)\) joined$/.exec(b))) return { type: "join", nick: m[1], ...splitMask(m[2]) };
		if ((m = /^(\S+) \(([^)]*)\) left(?: \(([\s\S]*)\))?$/.exec(b))) return { type: "part", nick: m[1], ...splitMask(m[2]), text: m[3] || "" };
		if ((m = /^(\S+) \(([^)]*)\) quit(?: \(([\s\S]*)\))?$/.exec(b))) return { type: "quit", nick: m[1], ...splitMask(m[2]), text: m[3] || "" };
		if ((m = /^(\S+) was kicked by (\S+)(?: \(([\s\S]*)\))?$/.exec(b))) return { type: "kick", nick: m[2], text: m[3] || "", extra: { target: m[1] } };
		if ((m = /^(\S+) set mode ([\s\S]+)$/.exec(b))) return { type: "mode", nick: m[1], text: m[2] };
		if ((m = /^(\S+) changed nick to (\S+)$/.exec(b))) return { type: "nick", nick: m[1], text: m[2] };
		if ((m = /^(\S+) changed host to '?([^']*)'?$/.exec(b))) return { type: "info", nick: m[1], text: `${m[1]} changed host to ${m[2]}` };
		if ((m = /^(\S+) changed topic to '([\s\S]*)'$/.exec(b))) return { type: "topic", nick: m[1], text: m[2] };
		return { type: "info", text: b };
	}
	if ((m = /^\* (\S+) ([\s\S]*)$/.exec(body))) return { type: "action", nick: stripMode(m[1]), text: m[2] };
	return null;
}

/** Stream a .log file, yielding messages (handles "| " multiline continuations). */
export async function* readTextLog(file, { tzOffsetMin = 0, open = (f) => fs.openSync(f, "r"), onSkip = () => {} } = {}) {
	const fd = open(file);
	const rl = readline.createInterface({ input: fs.createReadStream(null, { fd, encoding: "utf8" }), crlfDelay: Infinity });
	let prev = null;
	for await (const line of rl) {
		const m = TS.exec(line);
		if (!m) {
			if (prev && line) prev.text += "\n" + line; // stray wrapped line
			continue;
		}
		if (m[2].startsWith("| ") && prev) {
			prev.text += "\n" + m[2].slice(2); // draft/multiline continuation
			continue;
		}
		const parsed = parseLine(m[2]);
		const time = parseTime(m[1], tzOffsetMin);
		if (prev) yield prev;
		prev = parsed && !isNaN(time) ? { ...parsed, time } : null;
		if (!prev) onSkip(line);
	}
	if (prev) yield prev;
}

// ---------- sqlite conversion ----------

export function fromSqliteRow(row) {
	let j;
	try {
		j = JSON.parse(row.msg);
	} catch {
		return null;
	}
	const type = row.type;
	if (!KEEP_TYPES.has(type)) return null;
	const nick = j.from?.nick || null;
	const out = { time: Number(row.time), type, nick, text: j.text || "", msgid: row.msgid || null, self: !!j.self, highlight: !!j.highlight };
	if (j.hostmask) Object.assign(out, splitMask(j.hostmask));
	switch (type) {
		case "kick":
			out.extra = { target: j.target?.nick };
			break;
		case "nick":
			out.text = j.new_nick || "";
			break;
		case "invite":
			out.text = `invited ${j.invitedYou ? "you" : j.target?.nick || "someone"} to ${j.channel || ""}`.trim();
			out.highlight = !!j.invitedYou;
			break;
		case "chghost":
			out.type = "info";
			out.text = `${nick} changed host to ${j.new_ident}@${j.new_host}`;
			break;
	}
	return out;
}

// ---------- main ----------

/**
 * @param {object} o
 *  loungeHome, loungeUser, orivelHome, orivelUser, dryRun, tzOffsetMin, recentDays,
 *  includeParted, map: {loungeNameOrFolder: orivelNetworkName}, log(fn), privs
 */
export async function importTheLounge(o) {
	const log = o.log || console.log;
	// --skip / --only patterns: "#services", "#oper-*", "bob", or "Network/#chan"
	const compile = (list) => (list || []).map((p) => ({ re: globToRegExp(p), scoped: p.includes("/") }));
	const skipRes = compile(o.skip);
	const onlyRes = compile(o.only);
	const matches = (res, netName, bufName) => res.some(({ re, scoped }) => re.test(scoped ? `${netName}/${bufName}` : bufName));
	if (o.listOnly) o.dryRun = true;
	const listing = [];
	const privs = o.privs || makePrivs(null);
	const logsDir = o.logsDir || path.join(o.loungeHome, "logs", o.loungeUser);
	const sqliteFile = o.sqliteFile ?? path.join(path.dirname(logsDir), `${o.loungeUser}.sqlite3`);
	const configFile = o.configFile ?? path.join(path.dirname(path.dirname(logsDir)), "users", `${o.loungeUser}.json`);

	// ---- read The Lounge side ----
	const lounge = privs.asReader(() => {
		const r = { networks: [], folders: [], sqlite: null };
		try {
			r.config = JSON.parse(fs.readFileSync(configFile, "utf8"));
			r.networks = r.config.networks || [];
		} catch (e) {
			if (e.code === "EACCES") throw new Error(`Permission denied reading ${configFile} — run the import with sudo`);
			log(`  (no Lounge user config at ${configFile} — networks will be identified from folder names only)`);
		}
		try {
			r.folders = fs.readdirSync(logsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
		} catch (e) {
			if (e.code === "EACCES") throw new Error(`Permission denied reading ${logsDir} — run the import with sudo`);
			if (e.code !== "ENOENT") throw e;
			log(`  (no text logs at ${logsDir})`);
		}
		if (fs.existsSync(sqliteFile)) {
			const db = new DatabaseSync(sqliteFile, { readOnly: true });
			db.exec("PRAGMA busy_timeout = 30000"); // wait while The Lounge is writing
			// Older Lounge versions have no msgid column (added in 4.4); adapt to whatever exists.
			const cols = new Set(db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name));
			const missing = ["network", "channel", "time", "type", "msg"].filter((c) => !cols.has(c));
			if (missing.length) log(`  (SQLite log ${sqliteFile} has an unrecognised layout — missing ${missing.join(", ")}; using text logs only)`);
			else {
				r.sqlite = db;
				r.msgidCol = cols.has("msgid") ? "msgid" : "NULL AS msgid";
				r.plan = withRetry(() => pagingPlan(db));
				if (!cols.has("msgid")) log("  (older Lounge SQLite layout without message IDs — that's fine)");
			}
		} else log(`  (no SQLite log at ${sqliteFile})`);
		return r;
	});
	if (!lounge.folders.length && !lounge.sqlite) throw new Error(`Nothing to import: no text logs in ${logsDir} and no ${sqliteFile}`);

	// Build the list of Lounge networks: from config, plus any folders/uuids we couldn't match.
	const nets = lounge.networks.map((n) => ({ ...n, folder: null, sqliteIds: new Set() }));
	for (const folder of lounge.folders) {
		let n = nets.find((x) => loungeFolderName(x) === folder) || nets.find((x) => x.uuid && folder.length > 13 && x.uuid.endsWith(folder.slice(folder.lastIndexOf("-") + 1)));
		if (!n) {
			const name = folder.replace(/-[0-9a-f-]{4,}$/i, "");
			n = { name, uuid: null, channels: [], folder: null, sqliteIds: new Set(), orphan: true };
			nets.push(n);
		}
		n.folder = folder;
	}
	if (lounge.sqlite) {
		const ids = privs.asReader(() => withRetry(() => lounge.sqlite.prepare("SELECT DISTINCT network FROM messages").all().map((r) => r.network)));
		for (const id of ids) {
			let n = nets.find((x) => x.uuid === id) || nets.find((x) => x.folder && id.endsWith(x.folder.slice(x.folder.lastIndexOf("-") + 1)));
			if (!n) {
				n = { name: "Imported " + id.slice(0, 8), uuid: id, channels: [], folder: null, sqliteIds: new Set(), orphan: true };
				nets.push(n);
			}
			n.sqliteIds.add(id);
		}
	}

	// ---- Orivel side ----
	privs.start();
	const userFile = path.join(o.orivelHome, "users", `${o.orivelUser}.json`);
	if (!fs.existsSync(userFile)) throw new Error(`Orivel user "${o.orivelUser}" doesn't exist — create it first: orivel add ${o.orivelUser}`);
	const user = JSON.parse(fs.readFileSync(userFile, "utf8"));
	user.networks = user.networks || [];
	const store = o.dryRun ? null : new MessageStore(path.join(o.orivelHome, "messages.sqlite"));
	store?.db.exec("PRAGMA busy_timeout = 600000"); // the server may be building a search index
	const totals = { networks: 0, created: 0, buffers: 0, read: 0, imported: 0, duplicates: 0, alreadyPresent: 0, skipped: 0, orivelNetworkIds: [] };
	const recentCutoff = Date.now() - (o.recentDays ?? 90) * 86400_000;

	const saveUser = () => {
		if (o.dryRun) return;
		const tmp = userFile + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(user, null, "\t"), { mode: 0o600 });
		fs.renameSync(tmp, userFile);
	};
	try {
	for (const ln of nets) {
		if (!ln.folder && !ln.sqliteIds.size) continue;
		totals.networks++;
		// ---- map to an Orivel network ----
		const wanted = o.map?.[ln.name] || o.map?.[ln.folder] || null;
		let target =
			(wanted && user.networks.find((n) => n.name.toLowerCase() === wanted.toLowerCase())) ||
			(!wanted && ln.host && user.networks.find((n) => n.host?.toLowerCase() === ln.host.toLowerCase() && (!n.port || !ln.port || +n.port === +ln.port))) ||
			(!wanted && user.networks.find((n) => n.name?.toLowerCase() === String(ln.name).toLowerCase())) ||
			null;
		let created = false;
		if (!target) {
			target = {
				// Deterministic id: if an import is interrupted and re-run, messages land in the same network.
				id: "tl" + crypto.createHash("sha1").update(`${o.orivelUser}|${ln.uuid || ln.folder || ln.name}`).digest("hex").slice(0, 14),
				name: wanted || ln.name || ln.host || "Imported",
				host: ln.host || "irc.example.net",
				port: ln.port || 6697,
				tls: ln.tls ?? true,
				rejectUnauthorized: ln.rejectUnauthorized ?? true,
				password: ln.password || "",
				nick: ln.nick || o.orivelUser,
				username: ln.username || "",
				realname: ln.realname || "",
				sasl: {
					mechanism: ln.sasl === "external" ? "EXTERNAL" : "AUTO",
					account: ln.sasl === "plain" ? ln.saslAccount || "" : "",
					password: ln.sasl === "plain" ? ln.saslPassword || "" : "",
				},
				autojoin: (ln.channels || []).filter((c) => c.type !== "query" && CHANTYPES.includes(c.name?.[0])).map((c) => c.name),
				queries: [],
				commands: ln.commands || [],
				ignores: (ln.ignoreList || []).map((i) => i.hostmask || `${i.nick || "*"}!${i.ident || "*"}@${i.hostname || "*"}`).filter(Boolean),
				metadata: {},
				buffers: {},
				autoconnect: !!o.connect && !ln.orphan,
			};
			for (const c of ln.channels || []) if (c.muted) target.buffers[fold(c.name)] = { muted: true };
			user.networks.push(target);
			created = true;
			totals.created++;
		}
		if (!totals.orivelNetworkIds.includes(target.id)) totals.orivelNetworkIds.push(target.id);
		target.buffers = target.buffers || {};
		target.queries = target.queries || [];
		target.autojoin = target.autojoin || [];
		target.parted = target.parted || [];
		// Imported keys use rfc1459 folding; the next connect re-keys them to the server's CASEMAPPING.
		if (!o.listOnly && !o.dryRun) delete target.casemapChecked;
		const myNicks = new Set([ln.nick, target.nick].filter(Boolean).map((n) => fold(n)));
		const nickRes = [...new Set([ln.nick, target.nick].filter(Boolean))].map((n) => new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w])`, "i"));
		const lobbyName = cleanFilename(String(ln.name || ""));
		if (!o.listOnly) log(`\n${ln.name} → Orivel network “${target.name}”${created ? " (created" + (target.autoconnect ? ", will connect" : ", not auto-connecting") + ")" : ""}`);

		// ---- collect buffer names from both sources ----
		const buffers = new Map(); // folded name -> { name, files:[], sqliteChannels:Set }
		const bufEntry = (name) => {
			const key = fold(name);
			if (!buffers.has(key)) buffers.set(key, { name, file: null, sqliteChannels: new Set() });
			return buffers.get(key);
		};
		let sqliteChans = [];
		if (lounge.sqlite && ln.sqliteIds.size) {
			sqliteChans = privs.asReader(() =>
				[...ln.sqliteIds].flatMap((id) => withRetry(() => lounge.sqlite.prepare("SELECT DISTINCT channel FROM messages WHERE network = ?").all(id)).map((r) => ({ id, channel: r.channel }))),
			);
			for (const { id, channel } of sqliteChans) bufEntry(channel).sqliteChannels.add(id + "\0" + channel);
		}
		if (ln.folder) {
			const dir = path.join(logsDir, ln.folder);
			const entries = privs.asReader(() => fs.readdirSync(dir, { withFileTypes: true }));
			for (const e of entries) {
				if (e.isFile() && e.name.endsWith(".log")) {
					const base = e.name.slice(0, -4);
					// prefer the real name from sqlite if this is a cleaned version of it
					const real = sqliteChans.find((c) => cleanFilename(c.channel) === base)?.channel || base;
					bufEntry(real).file = path.join(dir, e.name);
				} else if (e.isDirectory()) {
					// legacy layout: <network>/<channel>/<date>.log
					const sub = path.join(dir, e.name);
					const files = privs.asReader(() => fs.readdirSync(sub).filter((f) => f.endsWith(".log")).sort());
					const b = bufEntry(e.name);
					b.dayFiles = files.map((f) => path.join(sub, f));
				}
			}
		}

		// ---- per buffer: stream both sources in time order, de-dupe, write in batches ----
		// Memory stays flat regardless of history size: nothing is accumulated per buffer.
		for (const [key, b] of buffers) {
			const isLobby = key === fold(lobbyName) || key === fold(String(ln.name || "").toLowerCase()) || b.name === "";
			const bufKey = isLobby ? "*server*" : key;
			const kind = isLobby ? "server" : CHANTYPES.includes(b.name[0]) ? "channel" : "query";
			const filterName = isLobby ? "*server*" : b.name;
			const excluded = (skipRes.length && matches(skipRes, ln.name, filterName)) || (onlyRes.length && !matches(onlyRes, ln.name, filterName));

			if (o.listOnly) {
				// Fast size overview: row counts come from The Lounge's index, text logs by file size.
				let rows = 0;
				if (b.sqliteChannels.size) {
					for (const pair of b.sqliteChannels) {
						const [id, channel] = pair.split("\0");
						rows += privs.asReader(() => withRetry(() => Number(lounge.sqlite.prepare("SELECT COUNT(*) AS n FROM messages WHERE network = ? AND channel = ?").get(id, channel).n)));
					}
				}
				let bytes = 0;
				for (const f of b.file ? [b.file] : b.dayFiles || []) bytes += privs.asReader(() => fs.statSync(f).size);
				listing.push({ net: ln.name, name: filterName, kind, rows, bytes, excluded });
				continue;
			}
			if (excluded) {
				totals.skippedBuffers = (totals.skippedBuffers || 0) + 1;
				log(`  ${filterName.padEnd(30)} skipped`);
				continue;
			}

			const sqliteIter = (function* () {
				if (!b.sqliteChannels.size) return;
				for (const pair of b.sqliteChannels) {
					const [id, channel] = pair.split("\0");
					for (const row of pagedRows(lounge.sqlite, lounge.plan, lounge.msgidCol, id, channel)) yield fromSqliteRow(row);
				}
			})();
			const files = b.file ? [b.file] : b.dayFiles || [];
			const textIter = (async function* () {
				for (const f of files) {
					yield* readTextLog(f, { tzOffsetMin: o.tzOffsetMin || 0, open: (p) => privs.asReader(() => fs.openSync(p, "r")), onSkip: () => totals.skipped++ });
				}
			})();

			// De-dupe window: duplicates from the two sources share the same timestamp,
			// so only keys from the last few seconds need remembering.
			const windowKeys = new Map(); // second -> Set(key)
			let count = 0;
			let inserted = 0;
			let last = 0;
			let newestChat = 0;
			const nickCounts = new Map();
			let pending = 0;
			const progress = process.stdout.isTTY && !o.quiet;
			const label = kind === "server" ? "server messages" : b.name;
			if (store) store.db.exec("BEGIN");
			try {
				const handle = (m) => {
					totals.read++;
					if (!m || !m.time || isNaN(m.time)) {
						totals.skipped++;
						return;
					}
					const sec = Math.floor(m.time / 1000);
					const dk = `${m.type}|${fold(m.nick || "")}|${(m.text || "").slice(0, 200)}`;
					let set = windowKeys.get(sec);
					if (set?.has(dk)) {
						totals.duplicates++;
						return;
					}
					if (!set) {
						set = new Set();
						windowKeys.set(sec, set);
						if (windowKeys.size > 30) for (const k of windowKeys.keys()) if (k < sec - 10) windowKeys.delete(k);
					}
					set.add(dk);
					count++;
					if (kind === "query" && m.nick && fold(m.nick) === key) nickCounts.set(m.nick, (nickCounts.get(m.nick) || 0) + 1);

					const self = m.self || (m.nick && myNicks.has(fold(m.nick)) && ["message", "action", "notice"].includes(m.type));
					const highlight = !self && (m.highlight || (["message", "action"].includes(m.type) && (kind === "query" || nickRes.some((re) => re.test(m.text || "")))));
					const msg = {
						id: m.msgid || "tl-" + crypto.createHash("sha1").update(`${target.id}|${bufKey}|${m.time}|${m.type}|${m.nick}|${m.text}`).digest("base64url").slice(0, 20),
						time: m.time,
						type: m.type,
						nick: m.nick ?? null,
						user: m.user,
						host: m.host,
						text: m.text || "",
						self: self || undefined,
						highlight: highlight || undefined,
						extra: m.extra,
						imported: "thelounge",
					};
					if (!store || store.insert(o.orivelUser, target.id, bufKey, msg)) inserted++;
					if (m.time > last) last = m.time;
					if (m.time > newestChat && ["message", "action", "notice"].includes(m.type)) newestChat = m.time;
					if (store && ++pending >= 5000) {
						store.db.exec("COMMIT");
						store.db.exec("BEGIN");
						pending = 0;
					}
					if (progress && count % 50000 === 0) process.stdout.write(`\r  ${label.padEnd(30)} ${count.toLocaleString()} messages…`);
				};

				// Merge the two time-ordered streams (SQLite first on ties, so its richer copy wins).
				let x = privs.asReader(() => sqliteIter.next());
				let y = await textIter.next();
				const t = (r) => (r.value && r.value.time) || -Infinity;
				while (!x.done || !y.done) {
					if (y.done || (!x.done && t(x) <= t(y))) {
						handle(x.value);
						x = privs.asReader(() => sqliteIter.next());
					} else {
						handle(y.value);
						y = await textIter.next();
					}
				}
				if (store) store.db.exec("COMMIT");
			} catch (e) {
				if (store) store.db.exec("ROLLBACK");
				throw e;
			}
			if (progress && count >= 50000) process.stdout.write("\r" + " ".repeat(60) + "\r");
			if (!count) continue;

			// Text-log filenames are lowercased; recover the real spelling of the name.
			const fromConfig = (ln.channels || []).find((c) => fold(c.name || "") === key)?.name;
			if (fromConfig) b.name = fromConfig;
			else if (kind === "query" && nickCounts.size) b.name = [...nickCounts].sort((a, c) => c[1] - a[1])[0][0];

			totals.buffers++;
			totals.imported += inserted;
			totals.alreadyPresent += count - inserted;

			// Mark everything imported as read, and make the buffer visible where sensible
			const state = target.buffers[bufKey] || {};
			state.lastRead = Math.max(state.lastRead || 0, last);
			target.buffers[bufKey] = state;
			let note = "";
			if (kind === "query" && !target.queries.some((q) => fold(q) === key) && (o.includeAllQueries || newestChat >= recentCutoff)) {
				target.queries.push(b.name);
				note = " (opened)";
			} else if (kind === "channel" && !target.autojoin.some((c) => fold(c) === key)) {
				// Networks removed from The Lounge can't be rejoined anyway, so always show their channels.
				if ((o.includeParted || ln.orphan) && !target.parted.some((c) => fold(c) === key)) {
					target.parted.push(b.name);
					note = " (shown as parted)";
				} else note = " (history only — /join to see it)";
			}
			log(`  ${(kind === "server" ? "server messages" : b.name).padEnd(30)} ${String(count).padStart(9)} messages, ${String(inserted).padStart(9)} new${note}`);
		}
	}

		if (o.listOnly) {
			const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
			const mb = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : b >= 1024 ? (b / 1024).toFixed(0) + " kB" : b + " B");
			listing.sort((a, c) => c.rows + c.bytes / 100 - (a.rows + a.bytes / 100));
			log(`\n  ${"Conversation".padEnd(34)} ${"SQLite rows".padStart(12)} ${"Text log".padStart(10)}   Network`);
			for (const l of listing) log(`  ${(l.excluded ? "✗ " : "  ") + l.name.slice(0, 32).padEnd(32)} ${fmt(l.rows).padStart(12)} ${mb(l.bytes).padStart(10)}   ${l.net}`);
			const tot = listing.reduce((a, l) => ({ rows: a.rows + (l.excluded ? 0 : l.rows), bytes: a.bytes + (l.excluded ? 0 : l.bytes) }), { rows: 0, bytes: 0 });
			log(`\n  ${listing.length} conversations${listing.some((l) => l.excluded) ? `, ${listing.filter((l) => l.excluded).length} excluded (✗)` : ""} · to import: ${fmt(tot.rows)} SQLite rows + ${mb(tot.bytes)} of text logs`);
			totals.listed = listing.length;
		}
	} finally {
		// Even if something fails part-way, keep the networks/buffers imported so far;
		// re-running continues where it stopped (already-imported messages are skipped).
		saveUser();
	}
	return totals;
}
