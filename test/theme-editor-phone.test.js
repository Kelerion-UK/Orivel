// On a phone the theme editor's two columns overlapped: the colour rows (230px or more) spilled onto the right column.
// Narrow screens get one column (checked on a phone-sized screen too).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("the theme editor stacks into one column on narrow screens", () => {
	assert.match(src("components/ThemeEditor.vue"), /<div class="theme-editor-cols">/);
	assert.match(src("styles/app.css"), /@media \(max-width: 760px\) \{ \.theme-editor-cols \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
});

test("a colour row never asks for more width than it has", () => {
	assert.match(src("components/ThemeEditor.vue"), /minmax\(min\(230px, 100%\), 1fr\)/);
});
