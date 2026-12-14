// "Download my data": one zip with everything an account has in Orivel, laid out so a person can browse it:
//
//   README.txt, index.html
//   <network>/Channels/<#channel>.txt        readable text, one line per message (times are UTC)
//   <network>/Direct messages/<nick>.txt
//   <network>/Server messages.txt
//   Files/Your uploads/…                     files this account uploaded
//   Files/From chats/…                       files this Orivel server hosts that appear in those conversations
//
// No passwords, sign-in tokens, push subscriptions or network secrets are included. Messages stored under the
// account's own history key can only be read while the account is unlocked; the rest are left out and counted.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { formatLine } from "./textlog.js";

const LIMIT = 0xfffffff0; // no ZIP64: bigger archives are refused, with a clear message
const UPLOAD_LINK = /\/uploads\/([A-Za-z0-9_-]{16})\/([^\s"'<>)\]]+)/g;
const UPLOAD_ID = /^[A-Za-z0-9_-]{16}$/;

/** A streaming zip writer: entries are deflated as they come, so memory stays flat whatever the size. */
export class ZipWriter {
	constructor(write) {
		this.write = write; // async (Buffer) => void
		this.offset = 0;
		this.entries = [];
		this.names = new Set();
	}

	async put(buf) {
		this.offset += buf.length;
		if (this.offset > LIMIT) throw new Error("The export is larger than 4 GB: export fewer networks, or ask the server's admin to use `orivel export`");
		await this.write(buf);
	}

	unique(name) {
		let n = name;
		for (let i = 2; this.names.has(n.toLowerCase()); i++) {
			const dot = name.lastIndexOf(".");
			n = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
		}
		this.names.add(n.toLowerCase());
		return n;
	}

	/** Add an entry from an async iterable of Buffers/strings. */
	async add(name, chunks, date = new Date()) {
		name = this.unique(name);
		const nameBuf = Buffer.from(name, "utf8");
		const dos = dosTime(date);
		const start = this.offset;
		const h = Buffer.alloc(30);
		h.writeUInt32LE(0x04034b50, 0);
		h.writeUInt16LE(20, 4);
		h.writeUInt16LE(0x0808, 6); // data descriptor follows, names are UTF-8
		h.writeUInt16LE(8, 8); // deflate
		h.writeUInt16LE(dos.time, 10);
		h.writeUInt16LE(dos.date, 12);
		h.writeUInt16LE(nameBuf.length, 26);
		await this.put(Buffer.concat([h, nameBuf]));
		const def = zlib.createDeflateRaw({ level: 6 });
		let crc = 0;
		let size = 0;
		let csize = 0;
		const pump = (async () => {
			for await (const c of def) {
				csize += c.length;
				await this.put(c);
			}
		})();
		try {
			for await (const c of chunks) {
				const b = typeof c === "string" ? Buffer.from(c, "utf8") : c;
				crc = zlib.crc32(b, crc);
				size += b.length;
				if (!def.write(b)) await new Promise((r) => def.once("drain", r));
			}
		} finally {
			def.end();
			await pump;
		}
		const d = Buffer.alloc(16);
		d.writeUInt32LE(0x08074b50, 0);
		d.writeUInt32LE(crc >>> 0, 4);
		d.writeUInt32LE(csize, 8);
		d.writeUInt32LE(size, 12);
		await this.put(d);
		this.entries.push({ nameBuf, dos, crc: crc >>> 0, csize, size, start });
	}

	async finish() {
		const cdStart = this.offset;
		for (const e of this.entries) {
			const c = Buffer.alloc(46);
			c.writeUInt32LE(0x02014b50, 0);
			c.writeUInt16LE(20, 4);
			c.writeUInt16LE(20, 6);
			c.writeUInt16LE(0x0808, 8);
			c.writeUInt16LE(8, 10);
			c.writeUInt16LE(e.dos.time, 12);
			c.writeUInt16LE(e.dos.date, 14);
			c.writeUInt32LE(e.crc, 16);
			c.writeUInt32LE(e.csize, 20);
			c.writeUInt32LE(e.size, 24);
			c.writeUInt16LE(e.nameBuf.length, 28);
			c.writeUInt32LE(e.start, 42);
			await this.put(Buffer.concat([c, e.nameBuf]));
		}
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(this.entries.length, 8);
		end.writeUInt16LE(this.entries.length, 10);
		end.writeUInt32LE(this.offset - cdStart, 12);
		end.writeUInt32LE(cdStart, 16);
		await this.put(end);
	}
}

function dosTime(d) {
	const y = Math.max(1980, d.getFullYear());
	return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

/** A name safe for any file system, still readable (keeps spaces, # and unicode). */
export function friendlyName(s, fallback = "unnamed") {
	const n = String(s ?? "")
		.normalize("NFC")
		.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
		.replace(/^[.\s]+|[.\s]+$/g, "")
		.slice(0, 100);
	return n || fallback;
}

/** The text log's line, with a readable time ("[2026-12-14 10:30:00]"; UTC) instead of the ISO one. */
export function readableLine(m) {
	return formatLine(m).replace(/^\[(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)\.\d+Z\]/gm, "[$1 $2]");
}

const isChannel = (key) => /^[#&+!]/.test(key);

async function* messages(store, uid, net, buf) {
	let t = 0;
	let seen = new Set();
	for (;;) {
		const rows = store.from(uid, net, buf, t, 500);
		const fresh = rows.filter((r) => !seen.has(r.msg.id));
		if (!fresh.length) {
			if (rows.length < 500) return;
			t = rows[rows.length - 1].msg.time + 1; // a full page of already-seen rows at one instant: move on
			seen = new Set();
			continue;
		}
		for (const r of fresh) yield r.msg;
		const last = rows[rows.length - 1].msg.time;
		seen = new Set(rows.filter((r) => r.msg.time === last).map((r) => r.msg.id));
		if (rows.length < 500) return;
		t = last;
	}
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * Build the zip for one account. `session` is its UserSession; `uploadsDir` the server's uploads folder.
 * `write` receives the zip's bytes in order. Resolves to { chats, messages, files }.
 */
export async function exportUserZip({ session, store, uploadsDir, appName = "Orivel", write }) {
	const uid = session.username;
	const zip = new ZipWriter(write);
	const now = new Date();
	const index = []; // { net, kind, name, path, lines }
	const wanted = new Map(); // upload id → file name seen in a message
	let total = 0;

	for (const cfg of session.data.networks || []) {
		const netDir = friendlyName(cfg.name || cfg.host || cfg.id, "network");
		const used = new Set();
		for (const buf of store.bufferKeys(uid, cfg.id).sort()) {
			const kind = buf === "*server*" ? "server" : isChannel(buf) ? "channel" : "dm";
			const label = kind === "server" ? "Server messages" : buf;
			const folder = kind === "channel" ? "Channels" : kind === "dm" ? "Direct messages" : "";
			let name = friendlyName(label) + ".txt";
			let n = 2;
			while (used.has((folder + "/" + name).toLowerCase())) name = `${friendlyName(label)} (${n++}).txt`;
			used.add((folder + "/" + name).toLowerCase());
			const file = [netDir, folder, name].filter(Boolean).join("/");
			let lines = 0;
			const gen = (async function* () {
				yield `${label} on ${cfg.name || cfg.host}. Times are UTC.\n\n`;
				for await (const m of messages(store, uid, cfg.id, buf)) {
					lines++;
					const text = String(m.text || "");
					for (const mm of text.matchAll(UPLOAD_LINK)) wanted.set(mm[1], mm[2]);
					yield readableLine(m);
				}
			})();
			await zip.add(file, gen, now);
			if (lines) index.push({ net: cfg.name || cfg.host || cfg.id, kind, name: label, path: file, lines });
			total += lines;
		}
	}

	// Files: this account's own uploads first, then files from conversations that this server still has
	const files = [];
	const addFile = async (id, wantName, dir) => {
		if (!UPLOAD_ID.test(id)) return;
		const folder = path.join(uploadsDir, id);
		let list;
		try {
			list = fs.readdirSync(folder);
		} catch {
			return;
		}
		let decoded = wantName;
		try {
			decoded = decodeURIComponent(wantName || "");
		} catch {}
		const real = list.find((f) => f === decoded) || list[0];
		if (!real) return;
		const rel = `Files/${dir}/${friendlyName(real, "file")}`;
		const st = fs.statSync(path.join(folder, real));
		await zip.add(rel, fs.createReadStream(path.join(folder, real)), st.mtime);
		files.push({ dir, name: real, size: st.size, path: rel });
	};
	const mine = new Set();
	for (const u of session.data.uploads || []) {
		mine.add(u.id);
		await addFile(u.id, u.name, "Your uploads");
	}
	for (const [id, name] of wanted) if (!mine.has(id)) await addFile(id, name, "From chats");

	// README and index
	const readme =
		`Your ${appName} data, exported ${now.toISOString().slice(0, 16).replace("T", " ")} UTC for ${uid}.\n\n` +
		`Open index.html for a list, or browse the folders: one folder per network, with Channels, Direct messages and Server messages. ` +
		`Each conversation is a plain text file, one line per message. Files you uploaded, and files from your conversations that this server still holds, are in Files/.\n\n` +
		`Not included: passwords, sign-in tokens, push subscriptions and network passwords.\n` +
		`${total.toLocaleString("en-GB")} messages in ${index.length} conversations, ${files.length} files.\n`;
	await zip.add("README.txt", [readme], now);
	const nets = [...new Set(index.map((i) => i.net))];
	const html =
		`<!doctype html><meta charset="utf-8"><title>${esc(appName)} data for ${esc(uid)}</title><style>body{font:15px system-ui;max-width:48rem;margin:2rem auto;padding:0 1rem}h2{margin-top:1.6rem}li{margin:.15rem 0}small{color:#666}</style>` +
		`<h1>${esc(appName)} data for ${esc(uid)}</h1><p>Exported ${esc(now.toISOString().slice(0, 16).replace("T", " "))} UTC. Times in the text files are UTC.</p>` +
		nets.map((n) => `<h2>${esc(n)}</h2><ul>` + index.filter((i) => i.net === n).map((i) => `<li><a href="${i.path.split("/").map(encodeURIComponent).join("/")}">${esc(i.name)}</a> <small>${i.kind === "channel" ? "channel" : i.kind === "dm" ? "direct messages" : "server"} · ${i.lines} lines</small></li>`).join("") + "</ul>").join("") +
		(files.length ? `<h2>Files</h2><ul>` + files.map((f) => `<li><a href="${f.path.split("/").map(encodeURIComponent).join("/")}">${esc(f.name)}</a> <small>${esc(f.dir)} · ${Math.max(1, Math.round(f.size / 1024))} KB</small></li>`).join("") + "</ul>" : "");
	await zip.add("index.html", [html], now);
	await zip.finish();
	return { chats: index.length, messages: total, files: files.length };
}
