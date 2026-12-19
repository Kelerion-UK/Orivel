// Someone joining was a small muted line that got lost between messages (Dec 2026): joins get a band of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { evKind } from "../client/src/lib/events.js";

const css = fs.readFileSync(path.join(import.meta.dirname, "../client/src/styles/app.css"), "utf8");
const rule = (sel) => css.split("\n").find((l) => l.startsWith(sel + " {")) || "";

test("a join line has a coloured band and full-strength text", () => {
	assert.equal(evKind({ type: "join" }), "join");
	for (const sel of [".event-line.ev-join", ".ev-seg.ev-join"]) {
		assert.match(rule(sel), /background: color-mix\(in srgb, var\(--join-highlight, var\(--success\)\)/, sel);
		assert.match(rule(sel), /[{;] ?color: var\(--text\)/, sel);
	}
});

test("leaves and modes stay quiet", () => {
	assert.equal(evKind({ type: "quit" }), "left");
	assert.doesNotMatch(rule(".event-line.ev-left"), /background/);
});
