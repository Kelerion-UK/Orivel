// "/me text" has its own theme colour, which follows Primary text until one is chosen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BUILTIN_THEMES, COLOR_VARS, themeToCSS } from "../client/src/lib/themes.js";

test("no built-in theme sets it, so /me looks as it did", () => {
	for (const t of BUILTIN_THEMES) assert.doesNotMatch(themeToCSS(t), /--action-text/, t.id);
	assert.equal(COLOR_VARS.find((v) => v.key === "actionText").follows, "text");
});

test("a chosen colour reaches both places a /me line is drawn", () => {
	assert.match(themeToCSS({ ...BUILTIN_THEMES[0], colors: { ...BUILTIN_THEMES[0].colors, actionText: "#ff00aa" } }), /--action-text: #ff00aa;/);
	const css = readFileSync(new URL("../client/src/styles/app.css", import.meta.url), "utf8");
	for (const sel of [".msg.action .msg-text", ".msg-head .head-action"]) {
		const rule = css.split("\n").find((l) => l.startsWith(sel + " {"));
		assert.match(rule, /color: var\(--action-text, var\(--text\)\)/, sel);
	}
});
