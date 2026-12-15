// Export a The Lounge user's history and uploaded files as one zip, straight from The Lounge's own files,
// without Orivel and without The Lounge running (same layout as `orivel import-thelounge` reads):
//   <thelounge>/users/<user>.json, <thelounge>/logs/<user>/<net>-<id>/*.log, <thelounge>/logs/<user>.sqlite3,
//   <thelounge>/uploads/<2 hex>/<16 hex>  (only files that this user's messages link to)
// The zip's layout is described in userzip.js.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writeUserZip, linkScanner, fileOf } from "./userzip.js";
import { fromSqliteRow, loungeFolderName, pagedRows, pagingPlan, readTextLog, withRetry } from "./importers/thelounge.js";
import { globToRegExp } from "./util.js";

// Link /uploads/<16 hex>/<name>; the file is stored as uploads/<first 2 hex>/<16 hex> with no name (checked against a real
// install), so the name shown comes from the link. Older layouts keep a folder: uploads/<2>/<id>/<name>.
const UPLOAD_LINK = /\/uploads\/([0-9a-f]{16})\/([^\s"'<>)\]]+)/gi;

/** Merge two chronological message streams, dropping lines that are in both. */
export async function* mergeStreams(a, b) {
	const ia = a[Symbol.asyncIterator]();
	const ib = b[Symbol.asyncIterator]();
	let x = await ia.next();
	let y = await ib.next();
	let group = new Set();
	let groupTime = null;
	const key = (m) => `${m.type}|${m.nick || ""}|${m.text || ""}`;
	for (;;) {
		let m;
		if (x.done && y.done) return;
		if (y.done || (!x.done && x.value.time <= y.value.time)) {
			m = x.value;
			x = await ia.next();
		} else {
			m = y.value;
			y = await ib.next();
		}
		if (m.time !== groupTime) {
			group = new Set();
			groupTime = m.time;
		}
		const k = key(m);
		if (group.has(k)) continue;
		group.add(k);
		yield m;
	}
}

async function* none() {}

/**
 * o: { logsDir, sqliteFile, configFile, uploadsDir, tzOffsetMin, skip:[glob], only:[glob], log }
 * Returns the zip source for writeUserZip().
 */
export function loungeSource(o) {
	const log = o.log || (() => {});
	const compile = (l) => (l || []).map((p) => ({ re: globToRegExp(p), scoped: p.includes("/") }));
	const skipRes = compile(o.skip);
	const onlyRes = compile(o.only);
	const hit = (res, net, buf) => res.some(({ re, scoped }) => re.test(scoped ? `${net}/${buf}` : buf));

	let config = {};
	try {
		config = JSON.parse(fs.readFileSync(o.configFile, "utf8"));
	} catch {
		log(`(no Lounge user config at ${o.configFile}: networks are named from their folders)`);
	}
	let folders = [];
	try {
		folders = fs.readdirSync(o.logsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
	} catch {
		log(`(no text logs at ${o.logsDir})`);
	}
	let db = null;
	let msgidCol = "NULL AS msgid";
	let plan = "rowid";
	if (o.sqliteFile && fs.existsSync(o.sqliteFile)) {
		db = new DatabaseSync(o.sqliteFile, { readOnly: true });
		db.exec("PRAGMA busy_timeout = 30000");
		const cols = new Set(db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name));
		if (["network", "channel", "time", "type", "msg"].some((c) => !cols.has(c))) {
			log(`(${o.sqliteFile} has a layout this doesn't recognise: using the text logs only)`);
			db = null;
		} else {
			if (cols.has("msgid")) msgidCol = "msgid";
			plan = withRetry(() => pagingPlan(db));
		}
	}
	if (!folders.length && !db) throw new Error(`Nothing to export: no text logs in ${o.logsDir} and no usable ${o.sqliteFile}`);

	// Networks: from the config, plus folders and database ids that don't match one
	const nets = (config.networks || []).map((n) => ({ name: n.name || n.host || "network", uuid: n.uuid, cfg: n, folder: null, ids: new Set() }));
	for (const folder of folders) {
		let n = nets.find((x) => x.cfg && loungeFolderName(x.cfg) === folder) || nets.find((x) => x.uuid && folder.length > 13 && x.uuid.endsWith(folder.slice(folder.lastIndexOf("-") + 1)));
		if (!n) {
			n = { name: folder.replace(/-[0-9a-f-]{4,}$/i, ""), uuid: null, folder: null, ids: new Set() };
			nets.push(n);
		}
		n.folder = folder;
	}
	if (db) {
		for (const { network: id } of withRetry(() => db.prepare("SELECT DISTINCT network FROM messages").all())) {
			let n = nets.find((x) => x.uuid === id) || nets.find((x) => x.folder && id.endsWith(x.folder.slice(x.folder.lastIndexOf("-") + 1)));
			if (!n) {
				n = { name: "Network " + id.slice(0, 8), uuid: id, folder: null, ids: new Set() };
				nets.push(n);
			}
			n.ids.add(id);
		}
	}

	const networks = [];
	for (const n of nets) {
		if (!n.folder && !n.ids.size) continue;
		const bufs = new Map(); // folded name → { key, files: [], ids: Set }
		const slot = (name) => {
			const k = name.toLowerCase();
			if (!bufs.has(k)) bufs.set(k, { key: name, files: [], dbNames: new Set() });
			return bufs.get(k);
		};
		if (n.folder) {
			const dir = path.join(o.logsDir, n.folder);
			for (const f of fs.readdirSync(dir)) if (f.endsWith(".log")) slot(f.slice(0, -4)).files.push(path.join(dir, f));
		}
		if (db) {
			for (const id of n.ids) for (const { channel } of withRetry(() => db.prepare("SELECT DISTINCT channel FROM messages WHERE network = ?").all(id))) slot(channel).dbNames.add(`${id}\0${channel}`);
		}
		const buffers = [];
		for (const b of [...bufs.values()].sort((x, y) => x.key.localeCompare(y.key))) {
			if (onlyRes.length && !hit(onlyRes, n.name, b.key)) continue;
			if (hit(skipRes, n.name, b.key)) continue;
			buffers.push({
				key: b.key,
				messages: () => {
					const text = (async function* () {
						for (const f of b.files.sort()) yield* readTextLog(f, { tzOffsetMin: o.tzOffsetMin || 0 });
					})();
					const sql = db
						? (async function* () {
								for (const pair of b.dbNames) {
									const [id, channel] = pair.split("\0");
									for (const row of pagedRows(db, plan, msgidCol, id, channel)) {
										const m = fromSqliteRow(row);
										if (m) yield m;
									}
								}
							})()
						: none();
					return mergeStreams(text, sql);
				},
			});
		}
		networks.push({ name: n.name, buffers });
	}

	const root = o.uploadsDir ? path.resolve(o.uploadsDir) : null;
	return {
		networks,
		ownFiles: [],
		linkedFiles: root
			? linkScanner(UPLOAD_LINK, (m) => {
					let name = m[2];
					try {
						name = decodeURIComponent(name);
					} catch {}
					const id = m[1].toLowerCase();
					const rel = `${id.slice(0, 2)}/${id}`;
					const full = path.resolve(root, rel);
					if (full !== root && !full.startsWith(root + path.sep)) return null; // never outside the uploads folder
					const shown = path.basename(name);
					return fileOf(rel, shown, full) || (shown ? fileOf(rel, shown, path.resolve(full, shown)) : null);
				})
			: undefined,
	};
}

/** Write the zip to a file (atomically, mode 0600). Resolves to { chats, messages, files }. */
export async function exportLoungeZip(o) {
	const source = loungeSource(o);
	const tmp = o.out + ".part";
	const fd = fs.openSync(tmp, "w", 0o600);
	try {
		const r = await writeUserZip({
			who: o.who || "The Lounge",
			appName: "The Lounge",
			source,
			log: o.log,
			write: async (b) => {
				fs.writeSync(fd, b);
			},
		});
		fs.closeSync(fd);
		fs.renameSync(tmp, o.out);
		return r;
	} catch (e) {
		try {
			fs.closeSync(fd);
		} catch {}
		fs.rmSync(tmp, { force: true });
		throw e;
	}
}
