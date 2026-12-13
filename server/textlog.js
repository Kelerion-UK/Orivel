// Plain-text logs, written alongside the SQLite store.
//
// Layout (one stable folder per network, one file per conversation):
//   <logs dir>/<orivel user>/<network folder>/<#channel or nick>.log
//   <logs dir>/<orivel user>/<network folder>/(server).log
// The network folder is chosen once (from the network's name) and saved in the
// network's config as `logFolder`, so renaming the network never starts a new
// folder. Line format matches The Lounge's text logs, so existing grep habits
// and tools keep working.
import fs from "node:fs";
import path from "node:path";
import { makeCasefold } from "./irc/parser.js";

const fold = makeCasefold("rfc1459");
export const SERVER_FILE = "(server)"; // can't collide: channels start with #&+!, nicks can't contain "("

/** Safe file/folder name component. */
export function cleanName(name) {
	return (
		String(name)
			.replace(/[\/\\\0\x01-\x1f]/g, "_")
			.slice(0, 120)
			.trim()
			.replace(/^\.+/, "_") || "_"
	);
}

export function folderBase(networkName) {
	return cleanName(String(networkName || "network").replace(/\s+/g, "-"));
}

export function fileNameFor(bufKey) {
	return (bufKey === "*server*" ? SERVER_FILE : cleanName(fold(bufKey))) + ".log";
}

/** Format one Orivel message as a text-log line (The Lounge compatible). */
export function formatLine(m) {
	const ts = new Date(m.time).toISOString();
	const mask = m.user || m.host ? `${m.user || "*"}@${m.host || "*"}` : "";
	let line;
	switch (m.type) {
		case "message":
			line = `<${m.nick}> ${m.text}`;
			break;
		case "action":
			line = `* ${m.nick} ${m.text}`;
			break;
		case "notice":
			line = `-${m.nick}- ${m.text}`;
			break;
		case "join":
			line = `*** ${m.nick} (${mask}) joined`;
			break;
		case "part":
			line = `*** ${m.nick} (${mask}) left (${m.text || ""})`;
			break;
		case "quit":
			line = `*** ${m.nick} (${mask}) quit (${m.text || ""})`;
			break;
		case "kick":
			line = `*** ${m.extra?.target} was kicked by ${m.nick} (${m.text || ""})`;
			break;
		case "mode":
			line = `*** ${m.nick || "server"} set mode ${m.text}`;
			break;
		case "nick":
			line = `*** ${m.nick} changed nick to ${m.text}`;
			break;
		case "topic":
			line = `*** ${m.nick} changed topic to '${m.text}'`;
			break;
		case "invite":
			line = `*** ${m.nick} ${m.text}`;
			break;
		case "rename":
			line = `*** channel renamed from ${m.extra?.from} to ${m.extra?.to}${m.text ? ` (${m.text})` : ""}`;
			break;
		default:
			line = `*** ${m.nick ? m.nick + ": " : ""}${m.text}`;
	}
	if (m.redacted) line += " [deleted]";
	// multi-line messages: continuation lines are prefixed with "| "
	return `[${ts}] ${line.replace(/\r?\n/g, `\n[${ts}] | `)}\n`;
}

/** Keeps a small pool of append streams open; closed on reload so logrotate works. */
export class TextLogWriter {
	constructor(rootDir) {
		this.root = rootDir;
		this.streams = new Map(); // path -> { stream, used }
		this.max = 64;
		this.timer = setInterval(() => this.closeIdle(5 * 60_000), 60_000);
		this.timer.unref();
	}

	dirFor(username, folder) {
		return path.join(this.root, cleanName(username), cleanName(folder));
	}

	/**
	 * Hold all writes (queued in memory) and close every file, so a log rebuild/merge can run
	 * while Orivel keeps running. resume() writes the queued lines afterwards.
	 */
	async pause() {
		this.queue ||= [];
		this.paused = true;
		const ends = [...this.streams.values()].map((e) => new Promise((r) => (e.stream.writableFinished ? r() : e.stream.end(r))));
		this.streams.clear();
		await Promise.all(ends);
	}

	resume() {
		this.paused = false;
		const q = this.queue || [];
		this.queue = [];
		for (const a of q) this.write(...a);
		return q.length;
	}

	write(username, folder, bufKey, msg) {
		if (this.paused) {
			if (this.queue.length < 200_000) this.queue.push([username, folder, bufKey, msg]);
			return;
		}
		const dir = this.dirFor(username, folder);
		const file = path.join(dir, fileNameFor(bufKey));
		let e = this.streams.get(file);
		if (!e) {
			fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
			const stream = fs.createWriteStream(file, { flags: "a", mode: 0o640 });
			stream.on("error", (err) => {
				console.error(`[textlog] ${file}: ${err.message}`);
				this.streams.delete(file);
			});
			// Too many files open: close the least recently used ones — never the one we're about
			// to write to (it used to count as the oldest and lose this line: "write after end").
			if (this.streams.size >= this.max) this.closeIdle(0, this.streams.size - this.max + 1);
			e = { stream, used: Date.now() };
			this.streams.set(file, e);
		}
		e.used = Date.now();
		e.stream.write(formatLine(msg));
	}

	/** Move a conversation's file when its buffer is renamed (channel rename / nick change). */
	renameConversation(username, folder, fromKey, toKey) {
		const dir = this.dirFor(username, folder);
		const from = path.join(dir, fileNameFor(fromKey));
		const to = path.join(dir, fileNameFor(toKey));
		this.closeFile(from);
		this.closeFile(to);
		try {
			if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
		} catch (e) {
			console.error(`[textlog] rename ${from} → ${to}: ${e.message}`);
		}
	}

	closeFile(file) {
		const e = this.streams.get(file);
		if (e) {
			e.stream.end();
			this.streams.delete(file);
		}
	}

	closeIdle(idleMs, atLeast = 0) {
		const now = Date.now();
		const sorted = [...this.streams].sort((a, b) => a[1].used - b[1].used);
		let closed = 0;
		for (const [file, e] of sorted) {
			if ((idleMs > 0 && now - e.used >= idleMs) || closed < atLeast) {
				e.stream.end();
				this.streams.delete(file);
				closed++;
			}
		}
	}

	/** Close everything (on reload/shutdown); files are reopened on the next message. */
	closeAll() {
		for (const e of this.streams.values()) e.stream.end();
		this.streams.clear();
	}

	stop() {
		clearInterval(this.timer);
		this.closeAll();
	}
}

/** Pick a folder name for a network that no other network of this user uses. Stable once saved. */
export function assignFolder(net, siblings) {
	if (net.config.logFolder) return net.config.logFolder;
	const taken = new Set(siblings.filter((n) => n !== net).map((n) => n.config.logFolder).filter(Boolean));
	const base = folderBase(net.config.name || net.config.host);
	let name = base;
	for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
	net.config.logFolder = name;
	return name;
}
