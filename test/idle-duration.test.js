// The hover card's idle time: "30 days, 10 hours", not "Idle 43803 min".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

// time.js imports the store, so take formatDuration on its own, with plain English plurals
const body = /export function formatDuration[\s\S]*?\n}\n/.exec(src("lib/time.js"))[0].replace("export ", "");
const tn = (n, one, many) => (n === 1 ? one : many).replace("{n}", n);
const formatDuration = new Function("tn", body + "return formatDuration;")(tn);

test("formatDuration: every unit by default, the largest adjacent ones when capped", () => {
	assert.equal(formatDuration(93784), "1 day, 2 hours, 3 minutes, 4 seconds");
	assert.equal(formatDuration(43803 * 60, 2), "30 days, 10 hours");
	assert.equal(formatDuration(86400 + 300, 2), "1 day"); // not "1 day, 5 minutes": the hours are zero
	assert.equal(formatDuration(330, 2), "5 minutes, 30 seconds");
	assert.equal(formatDuration(42, 2), "42 seconds");
	assert.equal(formatDuration(0, 2), "0 seconds");
});

test("the hover card uses it for idle time", () => {
	const card = src("components/UserCard.vue");
	assert.match(card, /formatDuration\(whois\.idle, 2\)/);
	assert.doesNotMatch(card, /Idle \{n\} min/);
});
