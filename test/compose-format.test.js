// The colour panel by the message box: what it puts into the text, checked by reading it back the way
// every message is shown (parseFormatting).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyFormat, colorCode, textOn, hasFormatting, FORMAT } from "../client/src/lib/compose-format.js";
import { parseFormatting, IRC_COLORS } from "../client/src/lib/format.js";

const shown = (t) => parseFormatting(t).map((s) => [s.text, s.style.fg || null, s.style.bg || null, !!s.style.b]);

test("colouring a selection colours just that, and text after it stays plain", () => {
	const r = applyFormat("I see a red door", 8, 11, colorCode(4), "\x03");
	assert.deepEqual(shown(r.text), [
		["I see a ", null, null, false],
		["red", IRC_COLORS[4], null, false],
		[" door", null, null, false],
	]);
	assert.equal(r.text.slice(r.start, r.end), "red");
});

test("numbers next to a colour stay text", () => {
	// before the selection's end: two-digit codes, so "5 apples" isn't colour 45
	assert.deepEqual(shown(applyFormat("5 apples", 0, 0, colorCode(4)).text), [["5 apples", IRC_COLORS[4], null, false]]);
	// after the selection: "red5" mustn't turn into colour 5
	assert.deepEqual(shown(applyFormat("red5", 0, 3, colorCode(4), "\x03").text), [
		["red", IRC_COLORS[4], null, false],
		["5", null, null, false],
	]);
	// a comma and a digit right after a text colour mustn't become a background
	assert.deepEqual(shown(applyFormat(",5 left", 0, 0, colorCode(4)).text), [[",5 left", IRC_COLORS[4], null, false]]);
});

test("background colours come with a text colour that reads on them", () => {
	assert.equal(colorCode(4, 8), "\x0304,08");
	assert.equal(textOn(8), 1); // black on yellow
	assert.equal(textOn(2), 0); // white on navy
	assert.deepEqual(shown(applyFormat("hi", 0, 2, colorCode(textOn(2), 2), "\x03").text), [["hi", IRC_COLORS[0], IRC_COLORS[2], false]]);
});

test("bold with nothing selected starts bold at the cursor; Plain ends everything", () => {
	const r = applyFormat("ab", 1, 1, FORMAT.bold, FORMAT.bold);
	assert.equal(r.text, "a\x02b");
	assert.equal(r.start, 2);
	assert.deepEqual(shown(r.text + FORMAT.reset + "c"), [
		["a", null, null, false],
		["b", null, null, true],
		["c", null, null, false],
	]);
	assert.ok(hasFormatting(r.text) && !hasFormatting("plain text"));
});

test("the message box has the panel, closes it like the emoji panel, and shows a preview", () => {
	const c = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/Composer.vue"), "utf8");
	assert.match(c, /<div ref="formatWrap"[^>]*>\s*<button[^>]*showFormat = !showFormat/);
	assert.match(c, /\[fn\]\("pointerdown", formatOutside, true\)/);
	assert.match(c, /<FormatPicker v-if="showFormat"[^>]*@format="insertFormat"/);
	assert.match(c, /v-if="preview"[^>]*format-preview/);
});
