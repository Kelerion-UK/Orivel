// Speech to text for voice notes (config "speechToText"): ffmpeg turns the recording into 16 kHz mono WAV, whisper.cpp
// (its `whisper-cli`) turns that into text. Both are run as separate low-priority processes, one note at a time, so a
// small server stays responsive; nothing is kept on disk afterwards and nothing leaves the machine.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const STT_DEFAULTS = {
	enabled: false,
	whisper: "", // path of whisper.cpp's whisper-cli
	model: "", // path of a ggml model file, for example ggml-small.bin
	ffmpeg: "ffmpeg",
	language: "auto", // "auto" detects it (a little slower); or a code such as "en"
	threads: 2,
	maxSeconds: 300, // longer recordings are cut here
	maxQueue: 4, // notes waiting for their turn, across all users
	niceness: 10,
};

export function sttConfig(config) {
	const c = { ...STT_DEFAULTS, ...(config.speechToText || {}) };
	c.threads = Math.max(1, Math.min(16, Number(c.threads) || 2));
	c.maxSeconds = Math.max(5, Math.min(1800, Number(c.maxSeconds) || 300));
	c.maxQueue = Math.max(1, Math.min(50, Number(c.maxQueue) || 4));
	c.niceness = Math.max(0, Math.min(19, Number(c.niceness) || 0));
	if (!/^(auto|[a-z]{2,3})$/.test(String(c.language))) c.language = "auto";
	return c;
}

export function sttReady(config) {
	const c = sttConfig(config);
	return !!(config.voiceNotes && c.enabled && c.whisper && c.model);
}

/** Which demuxer a recording needs, from its first bytes. Forcing it stops ffmpeg following playlists or other files. */
export function containerOf(buf) {
	if (buf.length < 12) return null;
	if (buf.toString("latin1", 4, 8) === "ftyp") return "mov";
	if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "matroska"; // WebM
	if (buf.toString("latin1", 0, 4) === "OggS") return "ogg";
	if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WAVE") return "wav";
	if (buf.toString("latin1", 0, 4) === "fLaC") return "flac";
	if (buf.toString("latin1", 0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "mp3";
	return null;
}

function run(cmd, args, { timeoutMs, maxOut = 400_000 }) {
	return new Promise((resolve, reject) => {
		const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/local/bin:/usr/bin:/bin", LC_ALL: "C.UTF-8" } });
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			p.kill("SIGKILL");
			reject(new Error("timed out"));
		}, timeoutMs);
		p.stdout.on("data", (d) => out.length < maxOut && (out += d));
		p.stderr.on("data", (d) => err.length < 4000 && (err += d));
		p.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		p.on("close", (code) => {
			clearTimeout(timer);
			code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err.trim().split("\n").pop() || ""}`));
		});
	});
}

export class Transcriber {
	constructor(getConfig) {
		this.getConfig = getConfig;
		this.chain = Promise.resolve();
		this.waiting = 0;
		this.users = new Set();
	}

	/** Returns the text ("" if nobody was speaking). Rejects with an Error whose .status is the HTTP status to use. */
	async transcribe(audio, user) {
		const c = sttConfig(this.getConfig());
		const fail = (status, msg) => Object.assign(new Error(msg), { status });
		const kind = containerOf(audio);
		if (!kind) throw fail(415, "That doesn't look like a recording this server can read");
		if (this.users.has(user)) throw fail(429, "You already have a voice note being turned into text: wait for it");
		if (this.waiting >= c.maxQueue) throw fail(429, "Busy turning other voice notes into text: try again in a minute");
		this.users.add(user);
		this.waiting++;
		const job = this.chain.then(() => this.work(audio, kind, c));
		this.chain = job.catch(() => {});
		try {
			return await job;
		} catch (e) {
			if (e.status) throw e;
			console.error("[speech to text]", e.message);
			throw fail(500, "Couldn't turn that into text");
		} finally {
			this.waiting--;
			this.users.delete(user);
		}
	}

	async work(audio, kind, c) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-stt-"));
		try {
			const input = path.join(dir, "in");
			const wav = path.join(dir, "out.wav");
			fs.writeFileSync(input, audio, { mode: 0o600 });
			const nice = (cmd, args) => (c.niceness ? ["nice", ["-n", String(c.niceness), cmd, ...args]] : [cmd, args]);
			await run(...nice(c.ffmpeg, ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", kind, "-t", String(c.maxSeconds), "-i", input, "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav]), { timeoutMs: 60_000 });
			const text = await run(...nice(c.whisper, ["-m", c.model, "-f", wav, "-t", String(c.threads), "-nt", "-np", "-l", c.language]), { timeoutMs: (c.maxSeconds * 1.5 + 60) * 1000 });
			return text.replace(/\[[A-Z_ ]{3,}\]/g, "").replace(/\s+/g, " ").trim();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
}
