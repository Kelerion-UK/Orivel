// `orivel export`: write text (or JSON-lines) logs from Orivel's database —
// including imported history — using the same stable layout as live text logs.
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { DatabaseSync } from "node:sqlite";
import { formatLine, fileNameFor, assignFolder, cleanName } from "./textlog.js";
import { globToRegExp } from "./util.js";
import { HistoryCrypto, loadServerKey, rowAad } from "./history-crypto.js";

/**
 * o: { home, user, out, intoLogs, networks:[glob], only:[glob], skip:[glob], since, until, format: "text"|"jsonl", privs, log }
 * Returns { files, messages }.
 */
export function exportLogs(o) {
	const log = o.log || console.log;
	const privs = o.privs;
	const userFile = path.join(o.home, "users", `${o.user}.json`);
	if (!fs.existsSync(userFile)) throw new Error(`No such Orivel user "${o.user}"`);
	const user = JSON.parse(fs.readFileSync(userFile, "utf8"));
	const nets = (user.networks || []).map((c) => ({ config: c }));
	const db = new DatabaseSync(path.join(o.home, "messages.sqlite"), { readOnly: true });
	db.exec("PRAGMA busy_timeout = 10000");
	// Encrypted history: server-key rows can be exported (with the key file); an account's own can't, by design
	const encrypted = db.prepare("PRAGMA table_info(messages)").all().some((c) => c.name === "enc");
	let hc = null;
	if (encrypted) {
		let keyFile = "history.key";
		try {
			keyFile = JSON.parse(fs.readFileSync(path.join(o.home, "config.json"), "utf8")).history?.keyFile || keyFile;
		} catch {}
		const key = loadServerKey(path.resolve(o.home, keyFile));
		if (key) hc = new HistoryCrypto({ mode: "server", serverKey: key });
	}
	let unreadable = 0;
	const res = (l) => (l || []).map((p) => globToRegExp(p));
	const netRes = res(o.networks);
	const onlyRes = res(o.only);
	const skipRes = res(o.skip);
	const since = o.since ? Date.parse(o.since) : 0;
	const until = o.until ? Date.parse(o.until) + (/^\d{4}-\d\d-\d\d$/.test(o.until) ? 86400_000 : 0) : 8.64e15;
	if (isNaN(since) || isNaN(until)) throw new Error("--since/--until must be dates like 2024-01-31");
	const ext = o.format === "jsonl" ? ".jsonl" : ".log";
	let foldersChanged = false;
	const totals = { files: 0, messages: 0 };

	for (const net of nets) {
		const c = net.config;
		if (netRes.length && !netRes.some((re) => re.test(c.name || "") || re.test(c.logFolder || ""))) continue;
		if (o.networkIds && !o.networkIds.includes(c.id)) continue;
		if (!c.logFolder) {
			assignFolder(net, nets);
			foldersChanged = true;
		}
		const outDir = o.intoLogs ? path.join(o.out, cleanName(o.user), cleanName(c.logFolder)) : path.join(o.out, cleanName(c.logFolder));
		const bufs = db.prepare("SELECT DISTINCT buf FROM messages WHERE uid = ? AND net = ?").all(o.user, c.id).map((r) => r.buf);
		let netFiles = 0;
		for (const buf of bufs.sort()) {
			const label = buf === "*server*" ? "*server*" : buf;
			if (onlyRes.length && !onlyRes.some((re) => re.test(label))) continue;
			if (skipRes.some((re) => re.test(label))) continue;
			const file = path.join(outDir, fileNameFor(buf).replace(/\.log$/, ext));
			const tmp = file + ".tmp-export";
			let fd;
			let n = 0;
			const stmt = db.prepare(`SELECT data, mid${encrypted ? ", enc" : ""} FROM messages WHERE uid = ? AND net = ? AND buf = ? AND time >= ? AND time < ? AND type != 'hidden' ORDER BY time, id`);
			const fromDb = (function* () {
				for (const row of stmt.iterate(o.user, c.id, buf, since, until)) {
					let plain = row.data;
					if (row.enc) plain = row.enc === 1 && hc ? hc.openRow(o.user, rowAad(o.user, c.id, row.mid), row.data) : null;
					if (plain == null) {
						unreadable++;
						continue;
					}
					const m = JSON.parse(plain);
					yield o.format === "jsonl" ? JSON.stringify(m) + "\n" : formatLine(m);
				}
			})();
			// Rebuilding Orivel's own logs: merge with what's already in the file (lines Orivel wrote live,
			// messages deleted "for me", anything pruned from the database) — nothing that's there is lost.
			const existing = o.intoLogs && fs.existsSync(file) ? readLogEntries(file) : null;
			const write = (text) => {
				if (!fd) {
					privs.asReader(() => fs.mkdirSync(outDir, { recursive: true, mode: 0o750 }));
					fd = privs.asReader(() => fs.openSync(tmp, "w", 0o640));
				}
				fs.writeSync(fd, text);
				n++;
			};
			if (existing) mergeEntries(existing, fromDb, write);
			else for (const text of fromDb) write(text);
			if (!fd) continue;
			fs.closeSync(fd);
			privs.asReader(() => fs.renameSync(tmp, file)); // atomic replace
			privs.chownOut?.(file);
			totals.files++;
			totals.messages += n;
			netFiles++;
			if (o.verbose) log(`  ${path.relative(o.out, file).padEnd(50)} ${String(n).padStart(9)} lines`);
		}
		if (netFiles) {
			log(`  ${c.name} → ${outDir} (${netFiles} file${netFiles === 1 ? "" : "s"})`);
			privs.chownOut?.(outDir);
		}
	}
	db.close();
	// Persist any newly chosen folder names so live logging uses the same folders.
	if (foldersChanged) {
		const tmp = userFile + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(user, null, "\t"), { mode: 0o600 });
		fs.renameSync(tmp, userFile);
	}
	if (unreadable) log(`${unreadable} message${unreadable === 1 ? " is" : "s are"} encrypted with this account's own key (or a missing server key) and can't be exported.`);
	return totals;
}

/** Timestamp of a text-log entry ("[2026-07-20T11:35:23.000Z] …"); "" if it has none. */
function entryTime(text) {
	return text[0] === "[" ? text.slice(1, text.indexOf("]")) : "";
}

/**
 * Read a text log as entries, streaming (files can be gigabytes). A line that doesn't start
 * with "[timestamp]" belongs to the entry before it (multi-line messages).
 */
export function* readLogEntries(file) {
	const fd = fs.openSync(file, "r");
	const buf = Buffer.alloc(1 << 20);
	const decoder = new StringDecoder("utf8"); // never splits a character across chunks
	let rest = "";
	let cur = null;
	function* take(line) {
		if (cur === null || /^\[\d{4}-\d\d-\d\dT/.test(line)) {
			if (cur !== null) yield cur;
			cur = line + "\n";
		} else cur += line + "\n";
	}
	try {
		for (;;) {
			const got = fs.readSync(fd, buf, 0, buf.length, null);
			if (!got) {
				rest += decoder.end();
				if (rest) yield* take(rest);
				break;
			}
			const lines = (rest + decoder.write(buf.subarray(0, got))).split("\n");
			rest = lines.pop();
			for (const line of lines) yield* take(line);
		}
		if (cur !== null) yield cur;
	} finally {
		fs.closeSync(fd);
	}
}

/** Merge two time-ordered entry streams, writing each distinct entry once. */
export function mergeEntries(a, b, write) {
	const next = (it) => {
		const r = it.next();
		return r.done ? null : r.value;
	};
	let x = next(a);
	let y = next(b);
	let ts = null;
	let seen = new Set();
	const out = (text) => {
		const t = entryTime(text);
		if (t !== ts) {
			ts = t;
			seen = new Set();
		}
		if (seen.has(text)) return;
		seen.add(text);
		write(text);
	};
	while (x !== null || y !== null) {
		if (y === null || (x !== null && entryTime(x) <= entryTime(y))) {
			out(x);
			x = next(a);
		} else {
			out(y);
			y = next(b);
		}
	}
}

/**
 * `orivel merge-logs <from> <into>`: fold one text-log folder into another (e.g. an old folder named after
 * the server address into the network's own folder). Same conversation in both → merged in time order,
 * each line once; only in <from> → moved. <from> is removed when it ends up empty.
 */
export function mergeLogFolders({ root, user, from, into, dryRun = false, log = console.log }) {
	const base = path.join(root, user);
	const fromDir = path.isAbsolute(from) ? from : path.join(base, from);
	const intoDir = path.isAbsolute(into) ? into : path.join(base, into);
	if (!fs.existsSync(fromDir) || !fs.statSync(fromDir).isDirectory()) throw new Error(`No such log folder: ${fromDir}`);
	if (path.resolve(fromDir) === path.resolve(intoDir)) throw new Error("Those are the same folder");
	if (!dryRun) fs.mkdirSync(intoDir, { recursive: true, mode: 0o750 });
	const r = { moved: 0, merged: 0, lines: 0, left: [] };
	for (const e of fs.readdirSync(fromDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const src = path.join(fromDir, e.name);
		if (!e.isFile() || !/\.(log|jsonl)$/.test(e.name)) {
			r.left.push(e.name);
			continue;
		}
		const dst = path.join(intoDir, e.name);
		if (!fs.existsSync(dst)) {
			if (!dryRun) fs.renameSync(src, dst);
			r.moved++;
			log(`  moved   ${e.name}`);
			continue;
		}
		let n = 0;
		if (!dryRun) {
			const tmp = dst + ".tmp-merge";
			const fd = fs.openSync(tmp, "w", fs.statSync(dst).mode & 0o777);
			try {
				mergeEntries(readLogEntries(dst), readLogEntries(src), (text) => {
					fs.writeSync(fd, text);
					n++;
				});
			} finally {
				fs.closeSync(fd);
			}
			fs.renameSync(tmp, dst);
			fs.unlinkSync(src);
		}
		r.merged++;
		r.lines += n;
		log(`  merged  ${e.name}${dryRun ? "" : `  (${n.toLocaleString()} lines)`}`);
	}
	if (!dryRun && !fs.readdirSync(fromDir).length) fs.rmdirSync(fromDir);
	return r;
}
