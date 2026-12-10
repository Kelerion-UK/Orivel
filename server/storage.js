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
			mentions: this.db.prepare(
				`SELECT data, buf, net FROM messages WHERE uid=? AND type != 'hidden' AND data LIKE '%"highlight":true%' ORDER BY time DESC LIMIT ?`,
			),
		};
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

	/** Messages that carry a link, newest first (for "Links and files"). */
	withLinks(uid, { net, buf, limit = 300 } = {}) {
		const where = ["uid = ?", "type IN ('message','action','notice')", "(text LIKE '%http://%' OR text LIKE '%https://%' OR text LIKE '%www.%')"];
		const params = [uid];
		if (net) where.push("net = ?"), params.push(net);
		if (buf) where.push("buf = ?"), params.push(buf);
		return this.db
			.prepare(`SELECT data, buf, net FROM messages WHERE ${where.join(" AND ")} ORDER BY time DESC LIMIT ?`)
			.all(...params, limit)
			.map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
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

	mentions(uid, limit = 100) {
		return this.stmt.mentions.all(uid, limit).map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
	}

	search(uid, { query, net, buf, limit = 100 }) {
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
		let sql;
		if (q && this.fts) {
			const ftsQuery = q
				.split(/\s+/)
				.filter(Boolean)
				.map((w) => '"' + w.replace(/"/g, '""') + '"*')
				.join(" ");
			sql = `SELECT m.data, m.buf, m.net FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH ? AND ${where} ORDER BY m.time DESC LIMIT ?`;
			params.unshift(ftsQuery);
		} else if (q) {
			sql = `SELECT m.data, m.buf, m.net FROM messages m WHERE ${where} AND m.text LIKE ? ORDER BY m.time DESC LIMIT ?`;
			params.push("%" + q + "%");
		} else if (from) {
			sql = `SELECT m.data, m.buf, m.net FROM messages m WHERE ${where} ORDER BY m.time DESC LIMIT ?`;
		} else return [];
		params.push(limit);
		return this.db
			.prepare(sql)
			.all(...params)
			.map((r) => ({ net: r.net, buf: r.buf, msg: JSON.parse(r.data) }));
	}

	/** Remove messages older than maxAgeDays. */
	prune(maxAgeDays) {
		if (!maxAgeDays) return 0;
		const cutoff = Date.now() - maxAgeDays * 86400_000;
		return this.db.prepare("DELETE FROM messages WHERE time < ?").run(cutoff).changes;
	}
}
