// Voice notes: the microphone button is a config switch (default off), and a recording (m4a on iPhones, WebM/Ogg on
// Android and Firefox) is stored like any upload and served as audio, so it plays inline.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";

test("voiceNotes is off by default and shows up in the public info when switched on", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-voice-"));
	assert.equal(loadConfig(home).voiceNotes, false);
	const info = (voiceNotes) => OrivelServer.prototype.publicInfo.call({ config: { uploads: { enabled: true }, voiceNotes }, appName: () => "Orivel", mediaCapMB: () => 50, vapidKeys: () => ({}), publicBase: () => "" });
	assert.equal(info(undefined).voiceNotes, false);
	assert.equal(info(true).voiceNotes, true);
});

test("recorded audio is served with an audio type, not as video", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-voice-"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1" });
	await server.listen();
	try {
		for (const [file, mime] of [["voice-1.m4a", "audio/mp4"], ["voice-1.weba", "audio/webm"], ["voice-1.ogg", "audio/ogg"]]) {
			const dir = path.join(server.uploadsDir, "abc");
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, file), "x");
			const info = server.localUploadPreview(`http://x/uploads/abc/${file}`, { headers: { host: "x" } });
			assert.equal(info.type, "audio", file);
			assert.equal(info.mime, mime);
		}
	} finally {
		await server.close();
	}
});
