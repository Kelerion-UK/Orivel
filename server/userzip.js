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

const U32 = 0xffffffff;
const UPLOAD_LINK = /\/uploads\/([A-Za-z0-9_-]{16})\/([^\s"'<>)\]]+)/g;
const UPLOAD_ID = /^[A-Za-z0-9_-]{16}$/;

/**
 * A streaming zip writer: entries are deflated as they come, so memory stays flat whatever the size.
 * Archives and files over 4 GB, and over 65,535 entries, use ZIP64 (every entry carries the ZIP64 field in its
 * local header, since its size isn't known until it's written). `forceZip64` makes small archives use it too (tests).
 */
export class ZipWriter {
	constructor(write, { forceZip64 = false } = {}) {
		this.write = write; // async (Buffer) => void
		this.offset = 0;
		this.entries = [];
		this.names = new Set();
		this.force = forceZip64;
	}

	async put(buf) {
		this.offset += buf.length;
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
		h.writeUInt16LE(45, 4);
		h.writeUInt16LE(0x0808, 6); // data descriptor follows, names are UTF-8
		h.writeUInt16LE(8, 8); // deflate
		h.writeUInt16LE(dos.time, 10);
		h.writeUInt16LE(dos.date, 12);
		h.writeUInt32LE(U32, 18); // sizes: in the ZIP64 field below
		h.writeUInt32LE(U32, 22);
		h.writeUInt16LE(nameBuf.length, 26);
		h.writeUInt16LE(20, 28);
		const x = Buffer.alloc(20); // ZIP64 extra field, sizes filled in the descriptor
		x.writeUInt16LE(1, 0);
		x.writeUInt16LE(16, 2);
		await this.put(Buffer.concat([h, nameBuf, x]));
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
		const d = Buffer.alloc(24);
		d.writeUInt32LE(0x08074b50, 0);
		d.writeUInt32LE(crc >>> 0, 4);
		d.writeBigUInt64LE(BigInt(csize), 8);
		d.writeBigUInt64LE(BigInt(size), 16);
		await this.put(d);
		this.entries.push({ nameBuf, dos, crc: crc >>> 0, csize, size, start });
	}

	async finish() {
		const cdStart = this.offset;
		for (const e of this.entries) {
			const big = [this.force || e.size >= U32, this.force || e.csize >= U32, this.force || e.start >= U32];
			const extra = Buffer.alloc(4 + 8 * big.filter(Boolean).length);
			if (extra.length > 4) {
				extra.writeUInt16LE(1, 0);
				extra.writeUInt16LE(extra.length - 4, 2);
				let at = 4;
				[e.size, e.csize, e.start].forEach((v, i) => {
					if (big[i]) {
						extra.writeBigUInt64LE(BigInt(v), at);
						at += 8;
					}
				});
			}
			const c = Buffer.alloc(46);
			c.writeUInt32LE(0x02014b50, 0);
			c.writeUInt16LE(45, 4);
			c.writeUInt16LE(extra.length > 4 ? 45 : 20, 6);
			c.writeUInt16LE(0x0808, 8);
			c.writeUInt16LE(8, 10);
			c.writeUInt16LE(e.dos.time, 12);
			c.writeUInt16LE(e.dos.date, 14);
			c.writeUInt32LE(e.crc, 16);
			c.writeUInt32LE(big[1] ? U32 : e.csize, 20);
			c.writeUInt32LE(big[0] ? U32 : e.size, 24);
			c.writeUInt16LE(e.nameBuf.length, 28);
			c.writeUInt16LE(extra.length > 4 ? extra.length : 0, 30);
			c.writeUInt32LE(big[2] ? U32 : e.start, 42);
			await this.put(Buffer.concat([c, e.nameBuf, extra.length > 4 ? extra : Buffer.alloc(0)]));
		}
		const cdSize = this.offset - cdStart;
		const count = this.entries.length;
		if (this.force || count >= 0xffff || cdStart >= U32 || cdSize >= U32) {
			const z = Buffer.alloc(56);
			z.writeUInt32LE(0x06064b50, 0);
			z.writeBigUInt64LE(44n, 4);
			z.writeUInt16LE(45, 12);
			z.writeUInt16LE(45, 14);
			z.writeBigUInt64LE(BigInt(count), 24);
			z.writeBigUInt64LE(BigInt(count), 32);
			z.writeBigUInt64LE(BigInt(cdSize), 40);
			z.writeBigUInt64LE(BigInt(cdStart), 48);
			const loc = Buffer.alloc(20);
			loc.writeUInt32LE(0x07064b50, 0);
			loc.writeBigUInt64LE(BigInt(this.offset), 8);
			loc.writeUInt32LE(1, 16);
			await this.put(Buffer.concat([z, loc]));
			const end = Buffer.alloc(22);
			end.writeUInt32LE(0x06054b50, 0);
			end.writeUInt16LE(0xffff, 8);
			end.writeUInt16LE(0xffff, 10);
			end.writeUInt32LE(U32, 12);
			end.writeUInt32LE(U32, 16);
			await this.put(end);
			return;
		}
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(count, 8);
		end.writeUInt16LE(count, 10);
		end.writeUInt32LE(cdSize, 12);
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

/** One conversation of an Orivel account, oldest first, read in pages. */
async function* storeMessages(store, uid, net, buf) {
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
const href = (p) => p.split("/").map(encodeURIComponent).join("/");

/**
 * The zip itself, from any source of conversations and files:
 *   source.networks:    [{ name, buffers: [{ key, messages: () => AsyncIterable<message> }] }]
 *   source.ownFiles:    [{ key, name, size, mtime, open: () => Readable }]       → Files/Your uploads
 *   source.linkedFiles: (text) => [{ key, name, size, mtime, open }]             → Files/From chats (files the text links to)
 * Resolves to { chats, messages, files }.
 */
export async function writeUserZip({ who, appName = "Orivel", source, write, forceZip64 = false, log = () => {} }) {
	const zip = new ZipWriter(write, { forceZip64 });
	const now = new Date();
	const index = []; // { net, kind, name, path, lines }
	const linked = new Map(); // key → file
	let total = 0;

	for (const net of source.networks) {
		const netDir = friendlyName(net.name, "network");
		const used = new Set();
		for (const b of net.buffers) {
			const kind = b.key === "*server*" || b.key.startsWith("*") ? "server" : isChannel(b.key) ? "channel" : "dm";
			const label = kind === "server" ? "Server messages" : b.key;
			const folder = kind === "channel" ? "Channels" : kind === "dm" ? "Direct messages" : "";
			let name = friendlyName(label) + ".txt";
			let n = 2;
			while (used.has((folder + "/" + name).toLowerCase())) name = `${friendlyName(label)} (${n++}).txt`;
			used.add((folder + "/" + name).toLowerCase());
			const file = [netDir, folder, name].filter(Boolean).join("/");
			let lines = 0;
			const gen = (async function* () {
				yield `${label} on ${net.name}. Times are UTC.\n\n`;
				for await (const m of b.messages()) {
					lines++;
					for (const f of source.linkedFiles?.(String(m.text || "")) || []) linked.set(f.key, f);
					yield readableLine(m);
				}
			})();
			await zip.add(file, gen, now);
			if (lines) index.push({ net: net.name, kind, name: label, path: file, lines });
			total += lines;
			if (lines) log(`  ${net.name} / ${label}: ${lines.toLocaleString("en-GB")} lines`);
		}
	}

	const files = [];
	const addFile = async (f, dir) => {
		const rel = `Files/${dir}/${friendlyName(f.name, "file")}`;
		await zip.add(rel, f.open(), f.mtime || now);
		files.push({ dir, name: f.name, size: f.size, path: rel });
	};
	const own = new Set();
	for (const f of source.ownFiles || []) {
		own.add(f.key);
		await addFile(f, "Your uploads");
	}
	for (const [key, f] of linked) if (!own.has(key)) await addFile(f, "From chats");

	const when = now.toISOString().slice(0, 16).replace("T", " ");
	const readme =
		`Your ${appName} data, exported ${when} UTC for ${who}.\n\n` +
		`Open index.html for a list, or browse the folders: one folder per network, with Channels, Direct messages and Server messages. ` +
		`Each conversation is a plain text file, one line per message. Files you uploaded, and files from your conversations that are still on the server, are in Files/.\n\n` +
		`Not included: passwords, sign-in tokens, push subscriptions and network passwords.\n` +
		`${total.toLocaleString("en-GB")} messages in ${index.length} conversations, ${files.length} files.\n`;
	await zip.add("README.txt", [readme], now);
	const nets = [...new Set(index.map((i) => i.net))];
	const html =
		`<!doctype html><meta charset="utf-8"><title>${esc(appName)} data for ${esc(who)}</title><style>body{font:15px system-ui;max-width:48rem;margin:2rem auto;padding:0 1rem}h2{margin-top:1.6rem}li{margin:.15rem 0}small{color:#666}</style>` +
		`<h1>${esc(appName)} data for ${esc(who)}</h1><p>Exported ${esc(when)} UTC. Times in the text files are UTC.</p>` +
		nets.map((n) => `<h2>${esc(n)}</h2><ul>` + index.filter((i) => i.net === n).map((i) => `<li><a href="${href(i.path)}">${esc(i.name)}</a> <small>${i.kind === "channel" ? "channel" : i.kind === "dm" ? "direct messages" : "server"} · ${i.lines} lines</small></li>`).join("") + "</ul>").join("") +
		(files.length ? `<h2>Files</h2><ul>` + files.map((f) => `<li><a href="${href(f.path)}">${esc(f.name)}</a> <small>${esc(f.dir)} · ${Math.max(1, Math.round(f.size / 1024))} KB</small></li>`).join("") + "</ul>" : "");
	await zip.add("index.html", [html], now);
	await zip.finish();
	return { chats: index.length, messages: total, files: files.length };
}

/** Find files hosted in an uploads folder that a piece of text links to, via `resolve(match) → file|null`. */
export function linkScanner(pattern, resolve) {
	const seen = new Map(); // a link repeated through a long history is looked up once
	return (text) => {
		const out = [];
		for (const m of text.matchAll(pattern)) {
			if (!seen.has(m[0])) seen.set(m[0], resolve(m));
			if (seen.get(m[0])) out.push(seen.get(m[0]));
		}
		return out;
	};
}

export const fileOf = (key, name, full) => {
	try {
		const st = fs.statSync(full);
		if (!st.isFile()) return null;
		return { key, name, size: st.size, mtime: st.mtime, open: () => fs.createReadStream(full) };
	} catch {
		return null;
	}
};

/** Build the zip for one Orivel account. `session` is its UserSession; `uploadsDir` the server's uploads folder. */
export async function exportUserZip({ session, store, uploadsDir, appName = "Orivel", write, forceZip64 }) {
	const uid = session.username;
	const folderFile = (id, wantName) => {
		if (!UPLOAD_ID.test(id)) return null;
		let list;
		try {
			list = fs.readdirSync(path.join(uploadsDir, id));
		} catch {
			return null;
		}
		let decoded = wantName || "";
		try {
			decoded = decodeURIComponent(decoded);
		} catch {}
		const real = list.find((f) => f === decoded) || list[0];
		return real ? fileOf(id, real, path.join(uploadsDir, id, real)) : null;
	};
	const source = {
		networks: (session.data.networks || []).map((cfg) => ({
			name: cfg.name || cfg.host || cfg.id,
			buffers: store.bufferKeys(uid, cfg.id).sort().map((key) => ({ key, messages: () => storeMessages(store, uid, cfg.id, key) })),
		})),
		ownFiles: (session.data.uploads || []).map((u) => folderFile(u.id, u.name)).filter(Boolean),
		linkedFiles: linkScanner(UPLOAD_LINK, (m) => folderFile(m[1], m[2])),
	};
	return writeUserZip({ who: uid, appName, source, write, forceZip64 });
}
