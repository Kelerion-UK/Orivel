// The full-text index splits "G-Line" into "g" and "line": "gline" must still find it, and "g-line" find "gline".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";
import * as HX from "../server/history-crypto.js";

const LINES = ["G-Line added: *@example.com", "gline rejected", "Global K-line expired", "ok now then", "k now then", "I know", "an e-mail came", "email me", "there's a way", "going away", "a line about g", "G\u2011Line set"];
function fill(s) {
	LINES.forEach((text, i) => s.insert("u", "n", "*server*", { id: String(i), time: Date.now() + i, type: "message", nick: "irc", text }));
}
const CASES = {
	gline: [0, 1, 11],
	"g-line": [0, 1, 11],
	"G-LINE added": [0],
	"gline added": [0],
	"gline - added": [0],
	kline: [2],
	know: [5], // not "k now"
	email: [6, 7],
	"e-mail": [6, 7],
	away: [9], // not "a way"
};
async function check(s) {
	for (const [query, want] of Object.entries(CASES)) {
		for (const where of [{}, { net: "n", buf: "*server*" }]) {
			const got = (await s.search("u", { query, ...where })).map((r) => Number(r.msg.id)).sort((a, b) => a - b);
			assert.deepEqual(got, want, query);
		}
	}
}

test("a word is found with or without the hyphen after its first letter", async () => {
	const s = new MessageStore(":memory:");
	fill(s);
	await check(s);
});

test("the same on disk, through the search thread", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sh-"));
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	fill(s);
	await check(s);
	s.buildIndexes();
	await check(s);
	fs.rmSync(dir, { recursive: true, force: true });
});

test("the same in encrypted history (no index)", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sh-"));
	const s = new MessageStore(path.join(dir, "messages.sqlite"));
	s.setCrypto(new HX.HistoryCrypto({ mode: "server", serverKey: HX.loadServerKey(path.join(dir, "history.key"), { create: true }) }));
	fill(s);
	assert.equal(s.hasEncrypted(), true);
	for (const query of ["gline", "g-line"]) assert.deepEqual((await s.search("u", { query })).map((r) => Number(r.msg.id)).sort((a, b) => a - b), [0, 1, 11]);
	fs.rmSync(dir, { recursive: true, force: true });
});
