// Emoji in message text are split out whole (so hovering one can show its name).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { splitEmoji, hasEmoji } from "../client/src/lib/emoji.js";

const emojiOnly = (t) => splitEmoji(t).filter((p) => p.emoji).map((p) => p.text);

test("emoji sequences stay whole: skin tones, flags, families, keycaps", () => {
	assert.deepEqual(emojiOnly("ok 👍🏽 then 🇬🇧 and 👨‍👩‍👧 1️⃣ ❤️ 😂😂"), ["👍🏽", "🇬🇧", "👨‍👩‍👧", "1️⃣", "❤️", "😂", "😂"]);
	assert.equal(splitEmoji("hi 😂 there").map((p) => p.text).join(""), "hi 😂 there", "nothing lost or added");
	assert.deepEqual(emojiOnly("plain text, #chan, 100%"), []);
});

test("hasEmoji works every time (the global regex is reset)", () => {
	for (let i = 0; i < 3; i++) assert.equal(hasEmoji("a 😂"), true);
	assert.equal(hasEmoji("no emoji here"), false);
});

test("every emoji has a name in the bundled list", () => {
	const names = JSON.parse(fs.readFileSync(new URL("../client/src/assets/emoji-names.json", import.meta.url), "utf8"));
	assert.equal(names["😂"], "face with tears of joy");
	assert.equal(names["👍🏽"], "thumbs up: medium skin tone");
	assert.equal(names["🇬🇧"], "flag: United Kingdom");
	assert.equal(names["❤"], "red heart", "found without the emoji-style marker too");
	assert.ok(Object.keys(names).length > 3500);
});
