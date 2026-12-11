// Message storage on Node's built-in SQLite, with FTS5 full-text search.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export class MessageStore {
	constructor(file) {
		if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
		this.db = new DatabaseSync(file);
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
		this.stmt = {
			insert: this.db.prepare(
				`INSERT OR IGNORE INTO messages (uid, net, buf, mid, time, type, nick, text, data) VALUES (?,?,?,?,?,?,?,?,?)`,
			),
			before: this.db.prepare(
				`SELECT data FROM messages WHERE uid=? AND net=? AND buf=? AND time < ? AND type != 'hidden' ORDER BY time DESC, id DESC LIMIT ?`,
			),
			latestTime: this.db.prepare(`SELECT MAX(time) AS t FROM messages WHERE uid=? AND net=? AND buf=? AND type IN ('message','action','notice') AND mid NOT LIKE 'l-%'`),
			oldestTime: this.db.prepare(`SELECT MIN(time) AS t FROM messages WHERE uid=? AND net=? AND buf=?`),
			get: this.db.prepare(`SELECT data, buf FROM messages WHERE uid=? AND net=? AND mid=?`),
			update: this.db.prepare(`UPDATE messages SET data=?, text=? WHERE uid=? AND net=? AND mid=?`),
			// "Delete for me": the row stays as a tombstone so history replay (chathistory) can't bring it back,
			// but it's removed from the buffer, search, mentions, unread counts and exports.
			hide: this.db.prepare(`UPDATE messages SET type='hidden', text='', nick=NULL, data=? WHERE uid=? AND net=? AND buf=? AND mid=? AND type != 'hidden'`),
			countAfter: this.db.prepare(
				`SELECT COUNT(*) AS n, SUM(CASE WHEN data LIKE '%"highlight":true%' THEN 1 ELSE 0 END) AS h FROM messages WHERE uid=? AND net=? AND buf=? AND time > ? AND type IN ('message','action','notice') AND data NOT LIKE '%"self":true%'`,
			),
			renameBuf: this.db.prepare(`UPDATE messages SET buf=? WHERE uid=? AND net=? AND buf=?`),
			deleteBuf: this.db.prepare(`DELETE FROM messages WHERE uid=? AND net=? AND buf=?`),
			deleteNet: this.db.prepare(`DELETE FROM messages WHERE uid=? AND net=?`),
			deleteUser: this.db.prepare(`DELETE FROM messages WHERE uid=?`),
		};
	}

	/**
	 * Indexes for the lists that look across all of a user's history (Mentions, Links and files). Building
	 * them reads the whole table, which on a big history takes minutes and blocks everything, so it's only
	 * done when the server starts (before IRC connects), never during a hot update. Until they exist, those
	 * lists are read in slices (scanNewest).
	 */
	buildIndexes() {
		const t = Date.now();
		const missing = ["messages_hl", "messages_links"].filter((n) => !this.hasIndex(n));
		if (!missing.length) return;
		const big = (this.db.prepare("SELECT MAX(id) AS m FROM messages").get().m || 0) > 200_000;
		if (big) console.log("[storage] building search indexes for mentions and links (once; a large history takes a few minutes)…");
		this.db.exec(`CREATE INDEX IF NOT EXISTS messages_hl ON messages(uid, time) WHERE data LIKE '%"highlight":true%' AND type != 'hidden';
			CREATE INDEX IF NOT EXISTS messages_links ON messages(uid, time) WHERE type IN ('message','action','notice') AND (text LIKE '%http://%' OR text LIKE '%https://%' OR text LIKE '%www.%');`);
		if (big) console.log(`[storage] indexes built in ${Math.round((Date.now() - t) / 1000)} s`);
	}

	hasIndex(name) {
		return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name);
	}

	/** Insert; returns true if it was new (dedupe by msgid). */
	insert(uid, net, buf, msg) {
		const r = this.stmt.insert.run(uid, net, buf, msg.id, msg.time, msg.type, msg.nick ?? null, msg.text ?? "", JSON.stringify(msg));
		return r.changes > 0;
	}

	before(uid, net, buf, time, limit = 100) {
		return this.stmt.before
			.all(uid, net, buf, time, limit)
			.map((r) => JSON.parse(r.data))
			.reverse();
	}

	latestTime(uid, net, buf) {
		return this.stmt.latestTime.get(uid, net, buf)?.t ?? null;
	}

	oldestTime(uid, net, buf) {
		return this.stmt.oldestTime.get(uid, net, buf)?.t ?? null;
	}

	get(uid, net, mid) {
		const r = this.stmt.get.get(uid, net, mid);
		return r ? { msg: JSON.parse(r.data), buf: r.buf } : null;
	}

	/** Apply a mutation function to a stored message. Returns the updated message or null. */
	mutate(uid, net, mid, fn) {
		const found = this.get(uid, net, mid);
		if (!found) return null;
		const msg = fn(found.msg) || found.msg;
		this.stmt.update.run(JSON.stringify(msg), msg.text ?? "", uid, net, mid);
		return { msg, buf: found.buf };
	}

	/** Hide messages from this user's own history. Returns the msgids actually hidden. */
	hide(uid, net, buf, mids) {
		const done = [];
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

	unreadSince(uid, net, buf, time) {
		const r = this.stmt.countAfter.get(uid, net, buf, time || 0);
		return { unread: r?.n || 0, highlights: r?.h || 0 };
	}

	/**
	 * Newest-first search across all of a user's history (mentions, links, search). A big history (millions
	 * of rows) can't be read in one go: one query that has to visit every row and sort them blocks the whole
	 * server, IRC included, for minutes. So the table is read backwards in slices of row ids, newest first,
	 * letting everything else run between slices, until `limit` matches are found or `deadlineMs` has passed.
	 * Row ids follow arrival order (imported history may be older than its ids say; results are sorted by time).
	 * `fts`: an FTS5 query, matched through the search index instead of a plain filter. Returns { results, complete }.
	 */
	async scanNewest({ where, params = [], limit, fts = null, deadlineMs = 20_000, slice = 5_000 }) {
		const max = this.db.prepare("SELECT MAX(id) AS m FROM messages").get().m || 0;
		const sql = fts
			? `SELECT m.data, m.buf, m.net FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH ? AND f.rowid > ? AND f.rowid <= ? AND ${where} ORDER BY f.rowid DESC LIMIT ?`
			: `SELECT m.data, m.buf, m.net FROM messages m WHERE m.id > ? AND m.id <= ? AND ${where} ORDER BY m.id DESC LIMIT ?`;
		const stmt = this.db.prepare(sql);
		const out = [];
		const stop = Date.now() + deadlineMs;
		// At most two of these at once (each still leaves room for everything else between its slices)
		while ((this.activeScans || 0) >= 2) await new Promise((r) => setTimeout(r, 50));
		this.activeScans = (this.activeScans || 0) + 1;
		let hi = max;
		try {
			while (hi > 0 && out.length < limit) {
				const lo = Math.max(0, hi - slice);
				const rows = fts ? stmt.all(fts, lo, hi, ...params, limit - out.length) : stmt.all(lo, hi, ...params, limit - out.length);
				for (const r of rows) out.push({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) });
				hi = lo;
				if (hi > 0 && out.length < limit) {
					if (Date.now() > stop) break;
					await new Promise((r) => setImmediate(r)); // IRC, browsers and timers run between slices
				}
			}
		} finally {
			this.activeScans--;
		}
		return { results: out.sort((a, b) => b.msg.time - a.msg.time), complete: hi <= 0 || out.length >= limit };
	}

	/** Messages that carry a link, newest first (for "Links and files"). */
	async withLinks(uid, { net, buf, limit = 300 } = {}) {
		const where = ["m.uid = ?", "m.type IN ('message','action','notice')", "(m.text LIKE '%http://%' OR m.text LIKE '%https://%' OR m.text LIKE '%www.%')"];
		const params = [uid];
		if (net) where.push("m.net = ?"), params.push(net);
		if (buf) where.push("m.buf = ?"), params.push(buf);
		// One conversation, or the links index: straight there
		if ((net && buf) || this.hasIndex("messages_links")) {
			return this.db
				.prepare(`SELECT m.data, m.buf, m.net FROM messages m WHERE ${where.join(" AND ")} ORDER BY m.time DESC LIMIT ?`)
				.all(...params, limit)
				.map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
		}
		return (await this.scanNewest({ where: where.join(" AND "), params, limit })).results;
	}

	/** One conversation from a point in time onwards, oldest first (for "Jump to date"). */
	from(uid, net, buf, time, limit = 200) {
		return this.db
			.prepare(`SELECT data FROM messages WHERE uid=? AND net=? AND buf=? AND time >= ? AND type IN ('message','action','notice') ORDER BY time, id LIMIT ?`)
			.all(uid, net, buf, time, limit)
			.map((r) => ({ net, buf, msg: JSON.parse(r.data) }));
	}

	/** Has this user ever written in the conversation? */
	wroteIn(uid, net, buf) {
		return !!this.db.prepare(`SELECT 1 FROM messages WHERE uid=? AND net=? AND buf=? AND data LIKE '%"self":true%' LIMIT 1`).get(uid, net, buf);
	}

	/** Buffer keys that have history on a network. */
	bufferKeys(uid, net) {
		return this.db.prepare(`SELECT DISTINCT buf FROM messages WHERE uid=? AND net=?`).all(uid, net).map((r) => r.buf);
	}

	/** Nicks seen in a buffer, most frequent first. */
	nicksIn(uid, net, buf, limit = 20) {
		return this.db.prepare(`SELECT nick, COUNT(*) AS n FROM messages WHERE uid=? AND net=? AND buf=? AND nick IS NOT NULL AND nick != '' GROUP BY nick ORDER BY n DESC LIMIT ?`).all(uid, net, buf, limit).map((r) => r.nick);
	}

	renameBuffer(uid, net, from, to) {
		this.stmt.renameBuf.run(to, uid, net, from);
	}

	deleteBuffer(uid, net, buf) {
		this.stmt.deleteBuf.run(uid, net, buf);
	}

	deleteNetwork(uid, net) {
		this.stmt.deleteNet.run(uid, net);
	}

	deleteUser(uid) {
		return this.stmt.deleteUser.run(uid).changes;
	}

	async mentions(uid, limit = 100) {
		if (this.hasIndex("messages_hl")) {
			return this.db
				.prepare(`SELECT data, buf, net FROM messages WHERE uid = ? AND data LIKE '%"highlight":true%' AND type != 'hidden' ORDER BY time DESC LIMIT ?`)
				.all(uid, limit)
				.map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
		}
		return (await this.scanNewest({ where: `m.uid = ? AND m.type != 'hidden' AND m.data LIKE '%"highlight":true%'`, params: [uid], limit })).results;
	}

	async search(uid, { query, net, buf, limit = 100 }) {
		const params = [uid];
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
		if (!q && !from) return [];
		// One conversation and no words: its own index gets there directly
		if (!q && net && buf) {
			return this.db
				.prepare(`SELECT m.data, m.buf, m.net FROM messages m WHERE ${where} ORDER BY m.time DESC LIMIT ?`)
				.all(...params, limit)
				.map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
		}
		if (q && this.fts) {
			const ftsQuery = q
				.split(/\s+/)
				.filter(Boolean)
				.map((w) => '"' + w.replace(/"/g, '""') + '"*')
				.join(" ");
			return (await this.scanNewest({ where, params, limit, fts: ftsQuery })).results;
		}
		if (q) {
			where += " AND m.text LIKE ?";
			params.push("%" + q + "%");
		}
		return (await this.scanNewest({ where, params, limit })).results;
	}

	/** Remove messages older than maxAgeDays. */
	prune(maxAgeDays) {
		if (!maxAgeDays) return 0;
		const cutoff = Date.now() - maxAgeDays * 86400_000;
		return this.db.prepare("DELETE FROM messages WHERE time < ?").run(cutoff).changes;
	}
}
