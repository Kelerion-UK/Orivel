// Count badges: the number must show on the badge colour. High Contrast's unread badge is white, and the number
// was white too, so its counts were a blank white dot (Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_THEMES, themeToCSS } from "../client/src/lib/themes.js";

const varOf = (css, name) => new RegExp(`${name}: (#[0-9a-f]+);`).exec(css)?.[1];

test("High Contrast: black numbers on its white unread badge", () => {
	const css = themeToCSS(BUILTIN_THEMES.find((t) => t.id === "contrast"));
	assert.equal(varOf(css, "--unread-text"), "#000000");
});

test("every built-in theme gets badge text that reads on its badges", () => {
	for (const t of BUILTIN_THEMES) {
		const css = themeToCSS(t);
		assert.ok(varOf(css, "--unread-text"), t.id);
		assert.ok(varOf(css, "--highlight-badge-text"), t.id);
	}
});

test("the badges use those colours", () => {
	const css = fs.readFileSync(path.join(import.meta.dirname, "../client/src/styles/app.css"), "utf8");
	assert.doesNotMatch(css, /background: var\(--unread\); color: #fff;/);
	assert.match(css, /color: var\(--unread-text, #fff\)/);
	assert.match(css, /color: var\(--highlight-badge-text, #fff\)/);
});
