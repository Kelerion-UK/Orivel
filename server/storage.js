// Message storage on Node's built-in SQLite, with FTS5 full-text search.
//
// A history can be very large (millions of rows), and every query here runs on the server's one thread, so
// nothing may read or rewrite the whole table in one go: that froze a live server for ten minutes. Lists
// that look across all of a user's history are read in slices (scanNewest), indexes on a big history are built by
// another process (indexNext), schema upgrades only add things, and encryption converts old rows a slice at a time.
//
// History may be encrypted (history-crypto.js, config "history.encrypt"): then `data` holds an encrypted
// copy of the message, `text` is left empty (so the search index holds nothing), and what queries need
// without reading messages is in plain columns: nick, time, type and `flags`. Rows written before there were
// flags are still found by looking in their plain text, so nothing has to be rewritten to upgrade.
import { ftsQuery, includesWord, onlyApart } from "./search-words.js";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { ENC, rowAad } from "./history-crypto.js";

/** `flags` bits: things the server must find without being able to read the message. */
export const FLAG = { HIGHLIGHT: 1, SELF: 2, LINK: 4 };
const LINK_RE = /https?:\/\/|www\./i;
export const flagsOf = (msg) => (msg.highlight ? FLAG.HIGHLIGHT : 0) | (msg.self ? FLAG.SELF : 0) | (LINK_RE.test(msg.text || "") ? FLAG.LINK : 0);
const CHAT = "type IN ('message','action','notice')";
// The partial indexes and the queries that use them must spell these identically
const MENTION = `type != 'hidden' AND ((flags & 1) != 0 OR data LIKE '%"highlight":true%')`;
const LINKED = `${CHAT} AND ((flags & 4) != 0 OR text LIKE '%http://%' OR text LIKE '%https://%' OR text LIKE '%www.%')`;
const SELF = `((flags & 2) != 0 OR data LIKE '%"self":true%')`;
const SCHEMA_VERSION = 1;
/** Indexes that read the whole history to build: see buildIndexes and indexNext. */
const INDEXES = {
	messages_mentions: `DROP INDEX IF EXISTS messages_hl; CREATE INDEX IF NOT EXISTS messages_mentions ON messages(uid, time) WHERE ${MENTION};`,
	messages_linked: `DROP INDEX IF EXISTS messages_links; CREATE INDEX IF NOT EXISTS messages_linked ON messages(uid, time) WHERE ${LINKED};`,
	messages_nick: `CREATE INDEX IF NOT EXISTS messages_nick ON messages(uid, nick COLLATE NOCASE, time, net, buf) WHERE ${CHAT};`,
	messages_window: "CREATE INDEX IF NOT EXISTS messages_window ON messages(uid, net, buf);",
};
/** More rows than this: too many to build an index while everything waits. */
const BIG = 200_000;
/** Messages put aside during one build; past this it's stopped, as putting them back takes time too. */
const HELD_MAX = 20_000;
const BUILD_MAX_MS = 30 * 60_000;
const pause = () => new Promise((r) => setImmediate(r));

/** Changes kept per account for messages that are locked right now (see queueOp). */
const PENDING_OPS_MAX = 1000;

/** Lines sharing one moment that paging steps over one by one; past this, on to the moment before. */
export const SKIP_MAX = 5000;
const newestFirst = (rows) => rows.sort((a, b) => b.msg.time - a.msg.time);
/** Two lists of results as one, newest first, each message once. */
function joinResults(a, b) {
	const seen = new Set();
	return newestFirst([...a, ...b].filter((r) => !seen.has(r.net + "\0" + r.msg.id) && seen.add(r.net + "\0" + r.msg.id)));
}

/** One page of rows that run from `before.time` back (newest first), and where the next one starts. */
function timePage(rows, limit, before) {
	const results = rows.slice(before?.skip || 0, (before?.skip || 0) + limit);
	if (results.length < limit) return { results };
	const time = results.at(-1).msg.time;
	const skip = results.filter((r) => r.msg.time === time).length + (before?.time === time ? before.skip : 0);
	return { results, next: skip > SKIP_MAX ? { time: time - 1, skip: 0 } : { time, skip } };
}

export class MessageStore {
	constructor(file) {
		if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
		this.db = new DatabaseSync(file);
		this.building = null; // the index being built by another process: { name, child, … }
		this.held = null; // messages that arrive meanwhile: a small MessageStore of their own
		this.crypto = null; // HistoryCrypto, when history encryption is configured
		this.db.exec(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = NORMAL;
			PRAGMA busy_timeout = 10000;
			CREATE TABLE IF NOT EXISTS messages (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				uid TEXT NOT NULL,
				net TEXT NOT NULL,
				buf TEXT NOT NULL,
				mid TEXT NOT NULL,
				time INTEGER NOT NULL,
				type TEXT NOT NULL,
				nick TEXT,
				text TEXT,
				data TEXT NOT NULL
			);
			CREATE UNIQUE INDEX IF NOT EXISTS messages_mid ON messages(uid, net, mid);
			CREATE INDEX IF NOT EXISTS messages_buf_time ON messages(uid, net, buf, time);
		`);
		this.fts = true;
		try {
			this.db.exec(`
				CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
				CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
					INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
				END;
				CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
					INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
				END;
				CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF text ON messages BEGIN
					INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
					INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
				END;
			`);
		} catch {
			this.fts = false;
		}
		this.migrate();
		this.prepare();
	}

	/** Schema upgrades (also run on a hot update, see hotUpgrade): only instant ones, nothing rewrites rows. */
	migrate() {
		if (this.db.prepare("PRAGMA user_version").get().user_version >= SCHEMA_VERSION) return;
		const cols = new Set(this.db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name));
		this.db.exec("BEGIN");
		try {
			if (!cols.has("enc")) this.db.exec("ALTER TABLE messages ADD COLUMN enc INTEGER NOT NULL DEFAULT 0");
			if (!cols.has("flags")) this.db.exec("ALTER TABLE messages ADD COLUMN flags INTEGER NOT NULL DEFAULT 0");
			this.db.exec(`
				CREATE TABLE IF NOT EXISTS history_keys (uid TEXT NOT NULL, kid TEXT NOT NULL, sealed TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (uid, kid));
				CREATE TABLE IF NOT EXISTS history_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS pending_ops (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, net TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL);
			`);
			this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
	}

	prepare() {
		this.stmt = {
			insert: this.db.prepare(`INSERT OR IGNORE INTO messages (uid, net, buf, mid, time, type, nick, text, data, enc, flags) VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
			before: this.db.prepare(
				`SELECT data, enc, mid FROM messages WHERE uid=? AND net=? AND buf=? AND time < ? AND type != 'hidden' ORDER BY time DESC, id DESC LIMIT ?`,
			),
			after: this.db.prepare(
				`SELECT data, enc, mid FROM messages WHERE uid=? AND net=? AND buf=? AND time >= ? AND type != 'hidden' ORDER BY time, id LIMIT ?`,
			),
			latestTime: this.db.prepare(`SELECT MAX(time) AS t FROM messages WHERE uid=? AND net=? AND buf=? AND ${CHAT} AND mid NOT LIKE 'l-%'`),
			newestTime: this.db.prepare(`SELECT MAX(time) AS t FROM messages WHERE uid=? AND net=? AND buf=?`),
			oldestTime: this.db.prepare(`SELECT MIN(time) AS t FROM messages WHERE uid=? AND net=? AND buf=?`),
			get: this.db.prepare(`SELECT data, enc, buf, nick FROM messages WHERE uid=? AND net=? AND mid=?`),
			update: this.db.prepare(`UPDATE messages SET data=?, text=?, enc=?, flags=? WHERE uid=? AND net=? AND mid=?`),
			// "Delete for me": the row stays as a tombstone so history replay (chathistory) can't bring it back,
			// but it's removed from the buffer, search, mentions, unread counts and exports.
			hide: this.db.prepare(`UPDATE messages SET type='hidden', text='', nick=NULL, enc=0, flags=0, data=? WHERE uid=? AND net=? AND buf=? AND mid=? AND type != 'hidden'`),
			countAfter: this.db.prepare(
				`SELECT COUNT(*) AS n, SUM((flags & 1) != 0 OR data LIKE '%"highlight":true%') AS h FROM messages WHERE uid=? AND net=? AND buf=? AND time > ? AND ${CHAT} AND NOT ${SELF}`,
			),
			renameBuf: this.db.prepare(`UPDATE messages SET buf=? WHERE uid=? AND net=? AND buf=?`),
			deleteBuf: this.db.prepare(`DELETE FROM messages WHERE uid=? AND net=? AND buf=?`),
			deleteNet: this.db.prepare(`DELETE FROM messages WHERE uid=? AND net=?`),
			deleteUser: this.db.prepare(`DELETE FROM messages WHERE uid=?`),
			keyPut: this.db.prepare(`INSERT OR REPLACE INTO history_keys (uid, kid, sealed, created) VALUES (?,?,?,?)`),
			keyGet: this.db.prepare(`SELECT sealed FROM history_keys WHERE uid=? AND kid=?`),
			metaGet: this.db.prepare(`SELECT v FROM history_meta WHERE k=?`),
			metaSet: this.db.prepare(`INSERT OR REPLACE INTO history_meta (k, v) VALUES (?,?)`),
			metaDel: this.db.prepare(`DELETE FROM history_meta WHERE k=?`),
		};
		this.markedEncrypted = !!this.stmt.metaGet.get("encrypted");
	}

	/** Called by server/hot.js after the code was replaced: the live store may be on the old schema. */
	hotUpgrade() {
		this.crypto ??= null;
		this.building ??= null;
		this.held ??= null;
		try {
			this.writing(); // a build started by the old code: stop it, it's started again below
		} catch (e) {
			console.error(`[storage] putting waiting messages back: ${e.message}`);
		}
		this.migrate();
		this.prepare();
		this.startIndexes({ hot: true });
	}

	/** History encryption (a HistoryCrypto; mode "off" is kept too, to read rows still encrypted), or null. */
	setCrypto(hc) {
		this.crypto = hc || null;
		if (hc) hc.keyStore = { put: (uid, kid, sealed) => (this.writing(), this.stmt.keyPut.run(uid, kid, sealed, Date.now())), get: (uid, kid) => this.stmt.keyGet.get(uid, kid)?.sealed };
		// Overwrite freed pages with zeros, so text replaced by its encrypted form doesn't linger in the file
		this.db.exec(`PRAGMA secure_delete = ${hc && hc.mode !== "off" ? "ON" : "OFF"}`);
	}

	/**
	 * Indexes for the lists that look across all of a user's history (Mentions, Links and files) and for search:
	 * messages_nick finds what someone said; messages_window (row ids in order, per window) tells whether a
	 * word's match is in the window being searched without reading the message itself, which is what makes
	 * searching one window of millions of lines quick. Until they exist, those lists are read in slices (scanNewest).
	 *
	 * This builds them on the spot, with everything waiting: for a small history. A big one takes minutes:
	 * startIndexes has another process do it.
	 */
	buildIndexes() {
		for (const name of this.missingIndexes()) this.db.exec(INDEXES[name]);
	}

	missingIndexes() {
		return Object.keys(INDEXES).filter((n) => !this.hasIndex(n));
	}

	/** Get the indexes built: now when that's quick, otherwise in the background. Only for the running server. */
	startIndexes({ hot = false } = {}) {
		const file = this.heldFile();
		try {
			this.recoverHeld();
		} catch (e) {
			console.error(`[storage] messages waiting in ${file} can't be added to the history yet: ${e.message}`);
			return this.indexSoon(30_000);
		}
		if (!this.missingIndexes().length) return;
		if (!file || this.maxId() <= (this.bigRows ?? BIG)) return this.buildIndexes();
		this.indexTries = 0;
		// Not in the middle of connecting to IRC, or of a hot update that may yet be rolled back
		this.indexSoon(hot ? 30_000 : 60_000);
	}

	/** Put back messages left aside by a server that was killed during a build. Never while another one is running. */
	recoverHeld() {
		const file = this.heldFile();
		if (!file || this.held || !fs.existsSync(file)) return;
		this.openHeld();
		this.mergeHeld();
	}

	indexSoon(ms) {
		clearTimeout(this.indexTimer);
		// ?. as a hot update may have been rolled back to code without this
		(this.indexTimer = setTimeout(() => this.indexNext?.(), ms)).unref?.();
	}

	/** Wait longer each time, up to an hour: something keeps getting in the way. */
	indexRetry() {
		this.indexTries = (this.indexTries || 0) + 1;
		this.indexSoon(Math.min(3600_000, 30_000 * 2 ** (this.indexTries - 1)));
	}

	/**
	 * Have another process build the next missing index. SQLite lets everyone read meanwhile but nobody else
	 * write, and a write here would hold up the whole server. So until it's done new messages go to a small
	 * database of their own beside the history (`held`; on disk, so a crash doesn't lose them) and everything that reads
	 * looks there too. Writes of any other kind are rare and can't be put aside as simply: those stop the build
	 * (writing), and it's tried again later.
	 */
	indexNext() {
		if (this.building || !this.db.isOpen) return;
		if (this.held) {
			try {
				this.mergeHeld();
			} catch (e) {
				console.error(`[storage] putting waiting messages back: ${e.message}`);
				return this.indexRetry();
			}
		}
		const name = this.missingIndexes()[0];
		if (!name) return;
		if (this.pruning) return this.indexSoon(60_000);
		const file = this.db.location();
		const b = { name, child: null, at: Date.now(), count: 0 };
		try {
			// The index, its copy in the write-ahead log and the sorting all take room
			const { bavail, bsize } = fs.statfsSync(path.dirname(file));
			const need = fs.statSync(file).size / 2;
			if (bavail * bsize < need) {
				console.warn(`[storage] not building the search index ${name}: it needs about ${Math.ceil(need / 1048576)} MB of free disk space`);
				return this.indexSoon(6 * 3600_000);
			}
			// The log grows by the size of the index: back to a normal size afterwards
			this.db.exec("PRAGMA journal_size_limit = 67108864");
			this.openHeld();
			b.child = spawn(process.execPath, [...this.builderArgs(), file, INDEXES[name]], { stdio: ["ignore", "ignore", "pipe"] });
		} catch (e) {
			console.error(`[storage] can't build the search index ${name}: ${e.message}`);
			return this.indexRetry(); // which puts back what's been held
		}
		this.building = b;
		console.log(`[storage] building the search index ${name} in the background…`);
		let err = "";
		b.child.stderr.on("data", (d) => (err = (err + d).slice(-500)));
		b.onExit = () => b.child.kill("SIGKILL");
		process.once("exit", b.onExit);
		(b.timer = setTimeout(() => this.stopBuild?.("it took too long"), BUILD_MAX_MS)).unref?.();
		b.child.on("error", (e) => (err = e.message));
		b.child.on("close", (code) => {
			clearTimeout(b.timer);
			process.off("exit", b.onExit);
			if (this.building !== b) return; // stopped
			this.building = null;
			try {
				this.mergeHeld();
			} catch (e) {
				console.error(`[storage] putting waiting messages back: ${e.message}`);
				return this.indexRetry();
			}
			if (code !== 0 || !this.hasIndex(name)) {
				console.error(`[storage] building the search index ${name} failed: ${err.trim() || "exit code " + code}`);
				return this.indexRetry();
			}
			console.log(`[storage] search index ${name} built in ${Math.round((Date.now() - b.at) / 1000)} s (${b.count} new message${b.count === 1 ? "" : "s"} waited)`);
			this.indexTries = 0;
			this.indexSoon(1000);
		});
	}

	builderArgs() {
		return ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("./index-builder.js", import.meta.url))];
	}

	/**
	 * Before any write to the history itself: nobody else may be writing, and what was put aside goes in first.
	 * Throws when the database can't be written to.
	 */
	writing() {
		if (this.building) this.stopBuild("the history had to be changed");
		else if (this.held) this.mergeHeld();
	}

	/** Stop the build now, put back what was held, and try again later. */
	stopBuild(why) {
		const b = this.building;
		if (!b) return;
		this.building = null;
		clearTimeout(b.timer);
		b.child.kill("SIGKILL"); // SQLite waits (busy_timeout) the moment it takes to be gone
		console.log(`[storage] stopped building the search index ${b.name}: ${why}; trying again later`);
		this.indexRetry();
		this.mergeHeld();
	}

	/** The server is stopping. */
	stopIndexes() {
		try {
			this.writing();
		} catch (e) {
			console.error(`[storage] putting waiting messages back: ${e.message} (they're added at the next start)`);
		}
		clearTimeout(this.indexTimer);
	}

	heldFile() {
		const file = this.db.location();
		return file ? path.join(path.dirname(file), path.basename(file, ".sqlite") + "-held.sqlite") : null;
	}

	openHeld() {
		if (this.held) return;
		const h = new MessageStore(this.heldFile());
		h.crypto = this.crypto;
		h.small = true;
		this.held = h;
	}

	/** Move the messages put aside into the history, all or none, and remove their file. */
	mergeHeld() {
		const h = this.held;
		if (!h) return;
		this.held = null; // so the writes here go to the history
		const marked = this.markedEncrypted;
		let open = false;
		try {
			const rows = h.db.prepare("SELECT uid, net, buf, mid, time, type, nick, text, data, enc, flags FROM messages ORDER BY id").all();
			if (rows.length) {
				this.db.exec("BEGIN IMMEDIATE");
				open = true;
				for (const r of rows) {
					const done = this.stmt.insert.run(r.uid, r.net, r.buf, r.mid, r.time, r.type, r.nick, r.text, r.data, r.enc, r.flags);
					if (r.enc !== ENC.PLAIN) this.markEncrypted();
					if (done.changes && r.data.startsWith("e1:")) this.noteTodo(r.uid, Number(done.lastInsertRowid) - 1);
				}
				this.db.exec("COMMIT");
				open = false;
			}
		} catch (e) {
			if (open) this.db.exec("ROLLBACK");
			this.markedEncrypted = marked;
			this.held = h;
			throw e;
		}
		const file = h.db.location();
		h.db.close();
		for (const end of ["", "-wal", "-shm"]) fs.rmSync(file + end, { force: true });
	}

	hasIndex(name) {
		return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name);
	}

	maxId() {
		return this.db.prepare("SELECT MAX(id) AS m FROM messages").get().m || 0;
	}

	// ---------- encoding ----------

	encode(uid, net, msg) {
		const plain = JSON.stringify(msg);
		const flags = flagsOf(msg);
		if (!this.crypto || msg.type === "hidden") return { data: plain, text: msg.text ?? "", enc: ENC.PLAIN, flags };
		const { enc, data } = this.crypto.sealRow(uid, rowAad(uid, net, msg.id), plain);
		if (enc !== ENC.PLAIN) this.markEncrypted();
		return { data, text: enc === ENC.PLAIN ? (msg.text ?? "") : "", enc, flags };
	}

	/** A stored row back to its message, or null if it can't be read right now (the account is locked). */
	decode(uid, net, row) {
		if (!row.enc) return JSON.parse(row.data);
		if (!this.crypto) return null;
		try {
			const s = this.crypto.openRow(uid, rowAad(uid, net, row.mid), row.data);
			return s == null ? null : JSON.parse(s);
		} catch (e) {
			// A row that fails its integrity check was changed on disk, or is under a key we don't have
			this.decodeErrors = (this.decodeErrors || 0) + 1;
			if (this.decodeErrors <= 5) console.error(`[history] can't read a stored message (${uid}, ${net}): ${e.message}`);
			return null;
		}
	}

	/** Rows of one conversation → messages (unreadable ones left out). */
	decodeMsgs(uid, net, rows) {
		const out = [];
		for (const r of rows) {
			const msg = this.decode(uid, net, r);
			if (msg) out.push(msg);
		}
		return out;
	}

	/** Rows from anywhere (with net and buf) → { net, buf, msg } (unreadable ones left out). */
	decodeRows(uid, rows) {
		const out = [];
		for (const r of rows) {
			const msg = this.decode(uid, r.net, r);
			if (msg) out.push({ net: r.net, buf: r.buf, msg });
		}
		return out;
	}

	// Remembered rather than searched for: "is anything encrypted?" must not read the table
	markEncrypted() {
		if (this.markedEncrypted) return;
		this.writing();
		this.stmt.metaSet.run("encrypted", "1");
		this.markedEncrypted = true;
	}
	clearEncryptedMark() {
		this.writing();
		this.stmt.metaDel.run("encrypted");
		this.markedEncrypted = false;
	}
	/** Might there be encrypted rows? (then search reads through them instead of using the index) */
	hasEncrypted() {
		return this.markedEncrypted || !!this.held?.markedEncrypted;
	}

	/** An account's rows from this id on need (re)encrypting with its own key when it's next unlocked. */
	noteTodo(uid, id) {
		const cur = this.todo(uid);
		if (cur !== null && id >= cur) return;
		this.writing();
		this.stmt.metaSet.run("todo:" + uid, String(id));
	}
	todo(uid) {
		const v = this.stmt.metaGet.get("todo:" + uid)?.v;
		return v === undefined ? null : Number(v);
	}
	clearTodo(uid) {
		if (this.todo(uid) === null) return;
		this.writing();
		this.stmt.metaDel.run("todo:" + uid);
	}

	// ---------- writing ----------

	/** Insert; returns true if it was new (dedupe by msgid). */
	insert(uid, net, buf, msg) {
		if (this.held) {
			if (this.has(uid, net, msg.id)) return false;
			const isNew = this.held.insert(uid, net, buf, msg);
			if (isNew && this.building && ++this.building.count >= HELD_MAX) this.stopBuild("too many messages are waiting");
			return isNew;
		}
		const e = this.encode(uid, net, msg);
		const r = this.stmt.insert.run(uid, net, buf, msg.id, msg.time, msg.type, msg.nick ?? null, e.text, e.data, e.enc, e.flags);
		if (r.changes && e.data.startsWith("e1:")) this.noteTodo(uid, Number(r.lastInsertRowid) - 1);
		return r.changes > 0;
	}

	has(uid, net, mid) {
		return !!this.db.prepare("SELECT 1 FROM messages WHERE uid=? AND net=? AND mid=?").get(uid, net, mid);
	}

	get(uid, net, mid) {
		const held = this.held?.get(uid, net, mid);
		if (held) return held;
		const r = this.stmt.get.get(uid, net, mid);
		if (!r) return null;
		const msg = this.decode(uid, net, { ...r, mid });
		return msg ? { msg, buf: r.buf } : { locked: true, buf: r.buf, nick: r.nick };
	}

	/** Apply a mutation function to a stored message. Returns { msg, buf }, { locked, buf } or null. */
	mutate(uid, net, mid, fn) {
		if (this.held?.has(uid, net, mid)) return this.held.mutate(uid, net, mid, fn);
		const found = this.get(uid, net, mid);
		if (!found || found.locked) return found;
		const msg = fn(found.msg) || found.msg;
		this.writing();
		const e = this.encode(uid, net, msg);
		this.stmt.update.run(e.data, e.text, e.enc, e.flags, uid, net, mid);
		return { msg, buf: found.buf };
	}

	/** Hide messages from this user's own history. Returns the msgids actually hidden. */
	hide(uid, net, buf, mids) {
		const done = [];
		this.writing();
		this.db.exec("BEGIN");
		try {
			for (const mid of mids) {
				const r = this.stmt.hide.run(JSON.stringify({ id: mid, type: "hidden" }), uid, net, buf, String(mid));
				if (r.changes) done.push(mid);
			}
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
		return done;
	}

	// ---------- reading ----------

	before(uid, net, buf, time, limit = 100) {
		const rows = this.decodeMsgs(uid, net, this.stmt.before.all(uid, net, buf, time, limit)).reverse();
		if (!this.held) return rows;
		return [...rows, ...this.held.before(uid, net, buf, time, limit)].sort((a, b) => a.time - b.time).slice(-limit);
	}

	/** Messages from `time` on (that moment included), oldest first. */
	after(uid, net, buf, time, limit = 100) {
		const rows = this.decodeMsgs(uid, net, this.stmt.after.all(uid, net, buf, time, limit));
		if (!this.held) return rows;
		return [...rows, ...this.held.after(uid, net, buf, time, limit)].sort((a, b) => a.time - b.time).slice(0, limit);
	}

	/** The newest stored message of any kind (latestTime only counts ones with a server msgid). */
	newestTime(uid, net, buf) {
		const t = this.stmt.newestTime.get(uid, net, buf)?.t ?? null;
		const held = this.held?.newestTime(uid, net, buf) ?? null;
		return t === null || held === null ? (t ?? held) : Math.max(t, held);
	}

	latestTime(uid, net, buf) {
		const t = this.stmt.latestTime.get(uid, net, buf)?.t ?? null;
		const held = this.held?.latestTime(uid, net, buf) ?? null;
		return t === null || held === null ? (t ?? held) : Math.max(t, held);
	}

	oldestTime(uid, net, buf) {
		const t = this.stmt.oldestTime.get(uid, net, buf)?.t ?? null;
		const held = this.held?.oldestTime(uid, net, buf) ?? null;
		return t === null || held === null ? (t ?? held) : Math.min(t, held);
	}

	unreadSince(uid, net, buf, time) {
		const r = this.stmt.countAfter.get(uid, net, buf, time || 0);
		const held = this.held?.unreadSince(uid, net, buf, time);
		return { unread: (r?.n || 0) + (held?.unread || 0), highlights: (r?.h || 0) + (held?.highlights || 0) };
	}

	/**
	 * Newest-first search across all of a user's history (mentions, links, search). The table is read
	 * backwards in slices of row ids, letting IRC, browsers and timers run in between, until `limit` matches
	 * are found or `deadlineMs` has passed. Row ids follow arrival order (imported history may be older than
	 * its ids say; results are sorted by time). `fts`: an FTS5 query, matched through the search index.
	 * `stale`: asked between slices; true means nobody is waiting for this any more, so stop.
	 * `match`: a test on the decrypted message (encrypted history has no index). Returns { results, complete }.
	 * The deadline stays well inside the browser's 20 s wait for an answer: past it, what was found so far is
	 * returned. (It used to be 20 s too, so a slow search came back as "No results" while it had found some.)
	 * `before`: only row ids under this one. `next` in the answer, when there may be more: the `before` to go on with.
	 */
	async scanNewest({ uid, where, params = [], limit, fts = null, match = null, stale = null, deadlineMs = 12_000, slice = 5_000, before = null }) {
		const cols = "m.id, m.data, m.enc, m.mid, m.buf, m.net";
		const cap = match ? "" : " LIMIT ?";
		const stmt = this.db.prepare(
			fts
				? `SELECT ${cols} FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH ? AND f.rowid > ? AND f.rowid <= ? AND ${where} ORDER BY f.rowid DESC${cap}`
				: // NOT INDEXED: walk the row ids. Left to choose, SQLite took the (uid, net, buf) index instead and read
				  // the account's whole history for every slice, holding everything up for seconds each time.
				  `SELECT ${cols} FROM messages m NOT INDEXED WHERE m.id > ? AND m.id <= ? AND ${where} ORDER BY m.id DESC${cap}`,
		);
		const out = [];
		const stop = Date.now() + deadlineMs;
		// At most two of these at once (each still leaves room for everything else between its slices)
		while ((this.activeScans || 0) >= 2) {
			if (stale?.()) return { results: [], complete: false };
			await new Promise((r) => setTimeout(r, 50));
		}
		this.activeScans = (this.activeScans || 0) + 1;
		// Decrypting costs far more per row than reading, so smaller slices
		const step = match ? Math.min(slice, 500) : slice;
		let hi = before ? Math.min(this.maxId(), before - 1) : this.maxId();
		let next = null;
		try {
			while (hi > 0 && out.length < limit) {
				const lo = Math.max(0, hi - step);
				const args = fts ? [fts, lo, hi, ...params] : [lo, hi, ...params];
				if (!match) args.push(limit - out.length);
				for (const r of stmt.all(...args)) {
					if (out.length >= limit) break;
					next = r.id;
					const msg = this.decode(uid, r.net, r);
					if (msg && (!match || match(msg))) out.push({ net: r.net, buf: r.buf, msg });
				}
				hi = lo;
				if (hi > 0 && out.length < limit) {
					if (stale?.()) return { results: newestFirst(out), complete: false };
					if (Date.now() > stop) break;
					await pause();
				}
			}
		} finally {
			this.activeScans--;
		}
		const full = out.length >= limit;
		if (!full) next = hi > 0 ? hi + 1 : null; // out of time: go on from where it got to
		return { results: newestFirst(out), complete: hi <= 0 || full, ...(next && { next: { id: next } }) };
	}

	/**
	 * Words through the full-text index, newest first. Asked once, in a thread of its own: in slices (scanNewest)
	 * the index works out a word's whole match list again for every slice, so a common word over a big history ran
	 * out of time near the top. `window`: `where` names one window (uid, net and buf) and messages_window exists, so
	 * matches elsewhere are skipped without reading them. An in-memory history (guests) is small: slices do there.
	 */
	async searchIndex({ uid, where, params, limit, fts, window = false, stale = null, deadlineMs = 12_000, before = null }) {
		const file = this.db.location();
		if (!file || this.small) return this.scanNewest({ uid, where, params, limit, fts, stale, deadlineMs, before });
		const stop = Date.now() + deadlineMs;
		// A thread and its match list take memory: a few at once
		for (;;) {
			if (Date.now() > stop || stale?.()) return { results: [], complete: false };
			if ((this.activeSearches || 0) < 3) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		this.activeSearches = (this.activeSearches || 0) + 1;
		const rows = [];
		let failed = null;
		const complete = await new Promise((resolve) => {
			const sql = `SELECT m.id, m.data, m.enc, m.mid, m.buf, m.net FROM messages_fts f CROSS JOIN messages m ${window ? "INDEXED BY messages_window" : "NOT INDEXED"} ON m.id = f.rowid WHERE messages_fts MATCH ?${before ? " AND f.rowid < ?" : ""} AND ${where} ORDER BY f.rowid DESC LIMIT ?`;
			let w;
			try {
				w = new Worker(new URL("./search-worker.js", import.meta.url), { workerData: { file, sql, params: [fts, ...(before ? [before] : []), ...params, limit] }, execArgv: ["--disable-warning=ExperimentalWarning"] });
			} catch (e) {
				failed = e;
				return resolve(false);
			}
			const check = setInterval(() => (Date.now() > stop || stale?.()) && end(false), 50);
			const end = (all) => {
				clearInterval(check);
				w.terminate();
				resolve(all);
			};
			w.on("message", (m) => (m.row ? rows.push(m.row) : end(true)));
			w.on("error", (e) => ((failed = e), end(false)));
			w.on("exit", () => end(false)); // after an answer this changes nothing
		}).finally(() => this.activeSearches--);
		if (failed) {
			console.error("[storage] search thread failed, searching in slices instead:", failed.message);
			return this.scanNewest({ uid, where, params, limit, fts, stale, deadlineMs: Math.max(0, stop - Date.now()), before });
		}
		// A page full, or cut short part-way: more may follow the last one
		const next = rows.length && (rows.length >= limit || (!complete && !stale?.())) ? rows.at(-1).id : null;
		return { results: newestFirst(this.decodeRows(uid, rows)), complete, ...(next && { next: { id: next } }) };
	}

	/** Messages that carry a link, newest first (for "Links and files"). */
	async withLinks(uid, opts = {}) {
		return this.withHeld((s) => s.linksIn(uid, opts), opts.limit ?? 300);
	}

	/**
	 * A list of results from the history, and from the messages held beside it during an index build. Those are
	 * read first: put back in the history meanwhile, they're found twice rather than not at all.
	 */
	async withHeld(list, limit) {
		if (!this.held) return list(this);
		const held = await list(this.held).catch(() => []); // put back, and closed, while it was being read
		return joinResults(held, await list(this)).slice(0, limit);
	}

	async linksIn(uid, { net, buf, limit = 300, before = 0 }) {
		const where = ["uid = ?", LINKED];
		const params = [uid];
		if (before > 0) where.push("time < ?"), params.push(before); // the next page down
		if (net) where.push("net = ?"), params.push(net);
		if (buf) where.push("buf = ?"), params.push(buf);
		// One conversation, or the links index: straight there
		if ((net && buf) || this.hasIndex("messages_linked")) {
			return this.decodeRows(uid, this.db.prepare(`SELECT data, enc, mid, buf, net FROM messages WHERE ${where.join(" AND ")} ORDER BY time DESC LIMIT ?`).all(...params, limit));
		}
		return (await this.scanNewest({ uid, where: where.join(" AND "), params, limit })).results;
	}

	/** One conversation from a point in time onwards, oldest first (for "Jump to date"). */
	from(uid, net, buf, time, limit = 200) {
		const rows = this.db.prepare(`SELECT data, enc, mid FROM messages WHERE uid=? AND net=? AND buf=? AND time >= ? AND ${CHAT} ORDER BY time, id LIMIT ?`).all(uid, net, buf, time, limit);
		const out = this.decodeMsgs(uid, net, rows).map((msg) => ({ net, buf, msg }));
		if (!this.held) return out;
		return [...out, ...this.held.from(uid, net, buf, time, limit)].sort((a, b) => a.msg.time - b.msg.time).slice(0, limit);
	}

	/** Has this user ever written in the conversation? */
	wroteIn(uid, net, buf) {
		return !!this.db.prepare(`SELECT 1 FROM messages WHERE uid=? AND net=? AND buf=? AND ${SELF} LIMIT 1`).get(uid, net, buf) || !!this.held?.wroteIn(uid, net, buf);
	}

	/** Buffer keys that have history on a network. */
	bufferKeys(uid, net) {
		const keys = this.db.prepare(`SELECT DISTINCT buf FROM messages WHERE uid=? AND net=?`).all(uid, net).map((r) => r.buf);
		return this.held ? [...new Set([...keys, ...this.held.bufferKeys(uid, net)])] : keys;
	}

	/**
	 * Conversations with chat in them on a network, for those keys `wanted` accepts:
	 * [{ key, nick, first, last, count, more }]. Steps from key to key through messages_buf_time (a DISTINCT reads every
	 * row), letting everything else run in between; counting stops at `countMax` (`more`: there are more than that).
	 */
	async conversations(uid, net, wanted = () => true, { countMax = 20_000 } = {}) {
		const at = "uid=? AND net=? AND buf=?";
		const nextKey = this.db.prepare("SELECT buf FROM messages WHERE uid=? AND net=? AND buf > ? ORDER BY buf LIMIT 1");
		const newest = this.db.prepare(`SELECT time FROM messages WHERE ${at} AND ${CHAT} ORDER BY time DESC LIMIT 1`);
		const oldest = this.db.prepare(`SELECT time FROM messages WHERE ${at} AND ${CHAT} ORDER BY time LIMIT 1`);
		const count = this.db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE ${at} AND ${CHAT} LIMIT ?)`);
		const nicks = this.db.prepare(`SELECT nick FROM messages WHERE ${at} AND ${CHAT} ORDER BY time DESC LIMIT 50`);
		const out = [];
		for (let key = ""; (key = nextKey.get(uid, net, key)?.buf); await pause()) {
			if (!wanted(key)) continue;
			const last = newest.get(uid, net, key)?.time;
			if (last === undefined) continue; // only joins, WHOIS cards and the like
			const n = count.get(uid, net, key, countMax + 1).n;
			out.push({ key, last, first: oldest.get(uid, net, key).time, count: Math.min(n, countMax), more: n > countMax, nicks: [...new Set(nicks.all(uid, net, key).map((r) => r.nick).filter(Boolean))] });
		}
		return out;
	}

	/** Nicks seen in a buffer, most frequent first. */
	nicksIn(uid, net, buf, limit = 20) {
		return this.db.prepare(`SELECT nick, COUNT(*) AS n FROM messages WHERE uid=? AND net=? AND buf=? AND nick IS NOT NULL AND nick != '' GROUP BY nick ORDER BY n DESC LIMIT ?`).all(uid, net, buf, limit).map((r) => r.nick);
	}

	renameBuffer(uid, net, from, to) {
		this.writing();
		this.stmt.renameBuf.run(to, uid, net, from);
	}

	deleteBuffer(uid, net, buf) {
		this.writing();
		this.stmt.deleteBuf.run(uid, net, buf);
	}

	deleteNetwork(uid, net) {
		this.writing();
		this.stmt.deleteNet.run(uid, net);
		this.db.prepare("DELETE FROM pending_ops WHERE uid=? AND net=?").run(uid, net);
	}

	deleteUser(uid) {
		this.writing();
		this.db.prepare("DELETE FROM history_keys WHERE uid=?").run(uid);
		this.db.prepare("DELETE FROM pending_ops WHERE uid=?").run(uid);
		return this.stmt.deleteUser.run(uid).changes;
	}

	async mentions(uid, limit = 100) {
		return this.withHeld((s) => s.mentionsIn(uid, limit), limit);
	}

	async mentionsIn(uid, limit) {
		if (this.hasIndex("messages_mentions")) {
			return this.decodeRows(uid, this.db.prepare(`SELECT data, enc, mid, buf, net FROM messages WHERE uid = ? AND ${MENTION} ORDER BY time DESC LIMIT ?`).all(uid, limit));
		}
		return (await this.scanNewest({ uid, where: `m.uid = ? AND ${MENTION}`, params: [uid], limit })).results;
	}

	async search(uid, opts) {
		return (await this.searchParts(uid, opts)).results;
	}

	/**
	 * What people with this nick (or, with `prefix`, a nick starting like this) said, newest first, through
	 * messages_nick: straight to each nick's newest lines. Returns { results, complete }, and
	 * `next` after a full page: from that time on, leaving out the `skip` lines of that same time already given.
	 */
	async saidBy(uid, { nick, prefix = false, net, buf, limit: page, stale = null, deadlineMs = 8_000, before = null }) {
		const limit = page + (before?.skip || 0);
		const names = [];
		let complete = true;
		if (!prefix) names.push(nick);
		else {
			const next = this.db.prepare(`SELECT nick FROM messages INDEXED BY messages_nick WHERE uid = ? AND ${CHAT} AND nick COLLATE NOCASE > ? AND nick COLLATE NOCASE < ? ORDER BY nick COLLATE NOCASE LIMIT 1`);
			const first = this.db.prepare(`SELECT nick FROM messages INDEXED BY messages_nick WHERE uid = ? AND ${CHAT} AND nick = ? COLLATE NOCASE LIMIT 1`).get(uid, nick);
			if (first) names.push(first.nick);
			for (let at = nick; ; ) {
				const r = next.get(uid, at, nick + "\u{10FFFF}");
				if (!r) break;
				if (names.length >= 300) {
					complete = false; // one or two letters: too many people to go through
					break;
				}
				names.push((at = r.nick));
			}
		}
		const params = [];
		let where = "";
		if (net) (where += " AND net = ?"), params.push(net);
		if (buf) (where += " AND buf = ?"), params.push(buf);
		const mine = `FROM messages INDEXED BY messages_nick WHERE uid = ? AND ${CHAT} AND nick = ? COLLATE NOCASE`;
		const lines = this.db.prepare(`SELECT data, enc, mid, buf, net ${mine} AND time <= ? AND time > ?${where} ORDER BY time DESC LIMIT ?`);
		// Someone with millions of lines elsewhere and few in this window: go back through them in steps
		const back = this.db.prepare(`SELECT time ${mine} AND time <= ? ORDER BY time DESC LIMIT 1 OFFSET 20000`);
		const out = [];
		const stop = Date.now() + deadlineMs;
		for (const name of names) {
			let got = 0;
			for (let hi = before ? before.time : Number.MAX_SAFE_INTEGER; got < limit; ) {
				if (Date.now() > stop || stale?.()) {
					complete = false;
					break;
				}
				const older = where ? back.get(uid, name, hi)?.time : undefined;
				const lo = older === undefined ? -1 : Math.min(older, hi - 1);
				const rows = lines.all(uid, name, hi, lo, ...params, limit - got);
				got += rows.length;
				out.push(...this.decodeRows(uid, rows));
				await pause();
				if (lo < 0) break;
				hi = lo;
			}
		}
		return { ...timePage(newestFirst(out), page, before), complete };
	}

	/**
	 * Search, as { results, complete } (complete: false when it ran out of time before the oldest message).
	 * `part`: only "text" (what was said) or "names" (who said it), so a browser can show the first while the
	 * second is still being looked up; without it, both. Asked for one part, a full page comes with `next`: pass it
	 * back as `before` for the page of older ones.
	 */
	async searchParts(uid, opts) {
		// What's held is newer than the rest: it belongs on the first page only
		if (!this.held || opts.before) return this.searchIn(uid, opts);
		const held = await this.held.searchIn(uid, opts).catch(() => ({ results: [] }));
		const r = await this.searchIn(uid, opts);
		return { ...r, results: joinResults(held.results, r.results) };
	}

	async searchIn(uid, { query, net, buf, limit = 100, part = null, stale = null, before = null }) {
		const params = [uid];
		const none = { results: [], complete: true };
		let where = "m.uid = ?";
		if (net) {
			where += " AND m.net = ?";
			params.push(net);
		}
		if (buf) {
			where += " AND m.buf = ?";
			params.push(buf);
		}
		// from:nick filter
		let q = String(query || "").trim();
		const from = /(?:^|\s)from:(\S+)/.exec(q);
		if (from) {
			q = q.replace(from[0], " ").trim();
			where += " AND lower(m.nick) = lower(?)";
			params.push(from[1]);
		}
		if (!q && !from) return none;
		if (part === "names" && (!q || this.hasEncrypted() || !this.fts)) return none; // one pass does both there
		const byTime = !q && (this.hasIndex("messages_nick") || !!(net && buf));
		// A page asked for by row id, and since then an index by time was built: that page can't be found
		if (before && !(byTime ? before.time : q && part === "names" && this.hasIndex("messages_nick") ? before.time : before.id)) return { results: [], complete: false };
		if (!q && this.hasIndex("messages_nick")) return this.saidBy(uid, { nick: from[1], net, buf, limit, stale, before });
		// One conversation and no words: its own index gets there directly
		if (!q && net && buf) {
			const rows = this.db.prepare(`SELECT m.data, m.enc, m.mid, m.buf, m.net FROM messages m WHERE ${where} AND m.time <= ? ORDER BY m.time DESC LIMIT ?`).all(...params, before ? before.time : Number.MAX_SAFE_INTEGER, limit + (before?.skip || 0));
			return { ...timePage(this.decodeRows(uid, rows), limit, before), complete: true };
		}
		// A word also matches who said it: "Rebel" finds what Rebel said, not only lines with "Rebel" in them
		// As in the text, a word matches the start of a nick ("Rebel" → "Rebel_").
		const fold = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
		const words = fold(q).split(/\s+/).filter(Boolean);
		// Encrypted history has no search index: read and decrypt, newest first
		if (q && this.hasEncrypted()) {
			const match = (msg) => !msg.redacted && words.every((w) => includesWord(fold(msg.text || ""), w) || fold(msg.nick || "").startsWith(w));
			return this.scanNewest({ uid, where: `${where} AND m.${CHAT}`, params, limit, match, stale, before: before?.id });
		}
		if (q && this.fts) {
			const window = !!(net && buf) && this.hasIndex("messages_window");
			const byText = part === "names" ? none : this.searchIndex({ uid, where, params, limit, fts: ftsQuery(words), window, stale, before: before?.id });
			// One word: also what that nick said (the index only has the text). More words stay text-only there.
			let byNick = none;
			if (part !== "text" && words.length === 1 && !from) {
				byNick = this.hasIndex("messages_nick")
					? this.saidBy(uid, { nick: words[0], prefix: true, net, buf, limit, stale, before })
					: this.scanNewest({ uid, where: `${where} AND m.${CHAT} AND lower(m.nick) LIKE ? ESCAPE '\\'`, params: [...params, words[0].replace(/[\\%_]/g, "\\$&") + "%"], limit, stale, before: before?.id });
			}
			const [a, b] = await Promise.all([byText, byNick]);
			const seen = new Set();
			const results = [...a.results.filter((r) => !onlyApart(fold(r.msg.text || ""), words)), ...b.results]
				.filter((r) => !seen.has(r.net + "\0" + r.msg.id) && seen.add(r.net + "\0" + r.msg.id))
				.sort((x, y) => y.msg.time - x.msg.time)
				.slice(0, limit);
			const next = part === "text" ? a.next : part === "names" ? b.next : null;
			return { results, complete: a.complete && b.complete, ...(next && { next }) };
		}
		if (q) {
			where += " AND m.text LIKE ?";
			params.push("%" + q + "%");
		}
		return this.scanNewest({ uid, where, params, limit, stale, before: before?.id });
	}

	/**
	 * Remove messages older than maxAgeDays. There's no index on time alone, so a single DELETE would read the
	 * whole table while everything waits: it goes through the row ids a slice at a time instead.
	 */
	async prune(maxAgeDays, { slice = 2000 } = {}) {
		if (!maxAgeDays || this.pruning) return 0;
		this.pruning = true;
		let removed = 0;
		try {
			const cutoff = Date.now() - maxAgeDays * 86400_000;
			const del = this.db.prepare("DELETE FROM messages WHERE id > ? AND id <= ? AND time < ?");
			const first = (this.db.prepare("SELECT MIN(id) AS m FROM messages").get().m || 1) - 1;
			const max = this.maxId();
			for (let lo = first; lo < max; lo += slice) {
				if (!this.db.isOpen) break;
				this.writing();
				removed += Number(del.run(lo, lo + slice, cutoff).changes);
				await new Promise((r) => setTimeout(r, 5));
			}
			this.writing();
			// Changes waiting for a message that is going too (or already gone) are of no use any more
			this.db.prepare("DELETE FROM pending_ops WHERE time < ?").run(cutoff);
		} finally {
			this.pruning = false;
		}
		return removed;
	}

	// ---------- encryption housekeeping ----------

	/**
	 * Bring the rows with ids in (after, after + size] to the encoding they should have now: plain rows when
	 * encryption is on, server-key rows for an unlocked account with its own key, rows sealed while the
	 * account was away (re-sealed once unlocked), and the reverse when encryption is off. Rows that can't be
	 * read yet (a locked account) are left. Returns { next, done, changed, left }.
	 */
	convertSlice(after = 0, size = 500) {
		const hc = this.crypto;
		const max = this.maxId();
		const next = Math.min(max, after + size);
		let changed = 0;
		let left = 0;
		if (!hc) return { next: max, done: true, changed, left };
		const rows = this.db.prepare("SELECT id, uid, net, mid, data, enc FROM messages WHERE id > ? AND id <= ? AND type != 'hidden'").all(after, next);
		if (rows.every((r) => hc.current(r.uid, r.data, r.enc))) return { next, done: next >= max, changed, left };
		const upd = this.db.prepare("UPDATE messages SET data=?, text=?, enc=?, flags=? WHERE id=?");
		this.writing();
		this.db.exec("BEGIN");
		try {
			for (const r of rows) {
				if (hc.current(r.uid, r.data, r.enc)) continue;
				const msg = this.decode(r.uid, r.net, r);
				if (!msg) {
					left++;
					continue;
				}
				// A locked account's plain rows get the server key for now, and its own once unlocked
				if (hc.mode === "account" && hc.accounts.has(r.uid) && !hc.unlocked(r.uid)) {
					this.noteTodo(r.uid, r.id - 1);
					left++;
					if (r.enc !== ENC.PLAIN) continue;
					const { data } = hc.sealRow(r.uid, rowAad(r.uid, r.net, r.mid), JSON.stringify(msg), ENC.SERVER);
					this.markEncrypted();
					upd.run(data, "", ENC.SERVER, flagsOf(msg), r.id);
					changed++;
					continue;
				}
				const e = this.encode(r.uid, r.net, msg);
				if (e.enc === r.enc && e.data === r.data) continue;
				upd.run(e.data, e.text, e.enc, e.flags, r.id);
				changed++;
			}
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
		return { next, done: next >= max, changed, left };
	}

	/**
	 * Remove what's left of earlier unencrypted copies: rebuild the search index and rewrite the file.
	 * Blocks for as long as the database takes to copy, and needs that much free disk: for a stopped
	 * server (`orivel history compact`), or a small database.
	 */
	compact() {
		this.writing();
		if (this.fts) this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')");
		this.db.exec("VACUUM");
		this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	}

	// ---------- changes that arrive while an account is locked ----------

	/**
	 * Keep a change (reaction, edit, deletion) to a message we can't read now; it's applied on unlock.
	 * Only worth keeping when an unlock can ever happen: account mode, for an account that has a key. Otherwise
	 * the message is locked for good (the server's key file was replaced, say) and nothing would ever drain the
	 * queue. At most PENDING_OPS_MAX are kept per account, newest first. Returns whether it was kept.
	 */
	queueOp(uid, net, op) {
		if (this.crypto?.mode !== "account" || !this.crypto.accounts.has(uid)) return false;
		this.writing();
		const id = "op-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
		const { data } = this.crypto.sealRow(uid, rowAad(uid, net, id), JSON.stringify(op));
		this.db.prepare("INSERT INTO pending_ops (uid, net, data, time) VALUES (?,?,?,?)").run(uid, net, id + "|" + data, Date.now());
		this.db.prepare("DELETE FROM pending_ops WHERE uid=? AND id <= (SELECT id FROM pending_ops WHERE uid=? ORDER BY id DESC LIMIT 1 OFFSET ?)").run(uid, uid, PENDING_OPS_MAX);
		return true;
	}

	/** The queued changes for an (unlocked) account, oldest first, removed from the queue. */
	takeOps(uid) {
		const rows = this.db.prepare("SELECT id, net, data FROM pending_ops WHERE uid=? ORDER BY id").all(uid);
		const out = [];
		for (const r of rows) {
			const bar = r.data.indexOf("|");
			const s = this.crypto?.openRow(uid, rowAad(uid, r.net, r.data.slice(0, bar)), r.data.slice(bar + 1));
			if (s == null) continue;
			this.writing();
			out.push({ net: r.net, op: JSON.parse(s) });
			this.db.prepare("DELETE FROM pending_ops WHERE id=?").run(r.id);
		}
		return out;
	}
}
