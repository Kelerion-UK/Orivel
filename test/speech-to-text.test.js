// Speech to text for voice notes: off unless configured, accounts only, one note per user at a time, and the
// recordings are decoded with a forced demuxer. whisper-cli and ffmpeg are replaced by small shell scripts here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";
import { Transcriber, containerOf, sttConfig, sttReady } from "../server/transcribe.js";

const M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypM4A "), Buffer.alloc(16)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);

function fakeTools(delayMs = 0) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-stt-tools-"));
	const ffmpeg = path.join(dir, "ffmpeg");
	// the last argument is the output file; record how it was called
	fs.writeFileSync(ffmpeg, `#!/bin/sh\nfor a; do last="$a"; done\necho "$@" > "${dir}/ffmpeg-args"\nprintf RIFF > "$last"\n`, { mode: 0o755 });
	const whisper = path.join(dir, "whisper");
	fs.writeFileSync(whisper, `#!/bin/sh\nsleep ${delayMs / 1000}\necho "${dir}" >/dev/null\nprintf ' [BLANK_AUDIO] hello   world \\n'\n`, { mode: 0o755 });
	return { dir, ffmpeg, whisper, model: path.join(dir, "model.bin") };
}

test("it needs voiceNotes and a configured whisper and model", () => {
	assert.equal(sttReady({}), false);
	assert.equal(sttReady({ voiceNotes: true, speechToText: { enabled: true } }), false);
	assert.equal(sttReady({ voiceNotes: false, speechToText: { enabled: true, whisper: "/w", model: "/m" } }), false);
	assert.equal(sttReady({ voiceNotes: true, speechToText: { enabled: true, whisper: "/w", model: "/m" } }), true);
	const c = sttConfig({ speechToText: { threads: 999, language: "../x", maxSeconds: 1e9 } });
	assert.equal(c.threads, 16);
	assert.equal(c.language, "auto");
	assert.equal(c.maxSeconds, 1800);
});

test("the container comes from the first bytes, never from a name", () => {
	assert.equal(containerOf(M4A), "mov");
	assert.equal(containerOf(WEBM), "matroska");
	assert.equal(containerOf(Buffer.from("OggS" + "x".repeat(20))), "ogg");
	assert.equal(containerOf(Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n")), null, "a playlist is refused");
	assert.equal(containerOf(Buffer.from("ffconcat version 1.0\nfile /etc/passwd\n")), null);
});

test("a recording becomes text; the tools run with a forced demuxer, a file-only protocol list and no leftovers", async () => {
	const t = fakeTools();
	const cfg = { voiceNotes: true, speechToText: { enabled: true, whisper: t.whisper, model: t.model, ffmpeg: t.ffmpeg, niceness: 0 } };
	const tr = new Transcriber(() => cfg);
	assert.equal(await tr.transcribe(M4A, "ann"), "hello world", "[BLANK_AUDIO] and extra spaces are removed");
	const args = fs.readFileSync(path.join(t.dir, "ffmpeg-args"), "utf8");
	assert.match(args, /-f mov /);
	assert.match(args, /-protocol_whitelist file /);
	assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("orivel-stt-") && !f.includes("tools")).filter((f) => fs.readdirSync(path.join(os.tmpdir(), f)).length), [], "temporary files are removed");
	await assert.rejects(() => tr.transcribe(Buffer.from("not audio at all, really"), "ann"), { status: 415 });
});

test("one note at a time per user, and a cap on the queue", async () => {
	const t = fakeTools(400);
	const cfg = { voiceNotes: true, speechToText: { enabled: true, whisper: t.whisper, model: t.model, ffmpeg: t.ffmpeg, niceness: 0, maxQueue: 2 } };
	const tr = new Transcriber(() => cfg);
	const a = tr.transcribe(M4A, "ann");
	await assert.rejects(() => tr.transcribe(WEBM, "ann"), { status: 429 }, "same user twice");
	const b = tr.transcribe(WEBM, "bob");
	await assert.rejects(() => tr.transcribe(WEBM, "cat"), { status: 429 }, "queue full");
	assert.equal(await a, "hello world");
	assert.equal(await b, "hello world");
});

test("HTTP: not available unless configured; accounts only; no audio kept", async () => {
	const t = fakeTools();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-stt-srv-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1", voiceNotes: true };
	UserSession.create(path.join(home, "users"), "tester", hashPassword("s3cret!"));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	try {
		let r = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "tester", password: "s3cret!" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		const post = () => fetch(base + "/api/transcribe", { method: "POST", headers: { cookie }, body: M4A });
		assert.equal((await post()).status, 403, "off by default");
		assert.equal((await fetch(base + "/api/transcribe", { method: "POST", body: M4A })).status, 401, "needs a login");
		config.speechToText = { enabled: true, whisper: t.whisper, model: t.model, ffmpeg: t.ffmpeg, niceness: 0 };
		assert.equal(server.publicInfo().speechToText, true);
		r = await post();
		assert.equal(r.status, 200);
		assert.deepEqual(await r.json(), { text: "hello world" });
		assert.deepEqual(fs.readdirSync(server.uploadsDir), [], "nothing was stored in uploads");
	} finally {
		await server.close();
	}
});
