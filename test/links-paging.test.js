// Search → Links pages through every link, not just the newest few hundred.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageStore } from "../server/storage.js";

test("withLinks pages older links with before", async () => {
	const store = new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-links-")), "m.sqlite"));
	for (let i = 0; i < 25; i++) store.insert("u", "n1", "amara", { id: "m" + i, time: 1000 + i, type: "message", nick: "amara", text: `pic https://x.example/uploads/${i}.jpg` });
	store.insert("u", "n1", "amara", { id: "plain", time: 2000, type: "message", nick: "amara", text: "no link here" });
	const seen = [];
	let before = 0;
	for (;;) {
		const page = await store.withLinks("u", { net: "n1", buf: "amara", limit: 10, before });
		seen.push(...page.map((r) => r.msg.id));
		if (page.length < 10) break;
		before = page[page.length - 1].msg.time;
	}
	assert.equal(seen.length, 25);
	assert.equal(new Set(seen).size, 25);
	assert.equal(seen[0], "m24");
});
