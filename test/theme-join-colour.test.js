// The band on a join line has its own theme colour, which follows Online / success until one is chosen.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_THEMES, COLOR_VARS, themeToCSS } from "../client/src/lib/themes.js";

test("no built-in theme sets it: joins keep the theme's green", () => {
	for (const t of BUILTIN_THEMES) assert.doesNotMatch(themeToCSS(t), /--join-highlight/, t.id);
	assert.equal(COLOR_VARS.find((v) => v.key === "joinHighlight").follows, "success");
});

test("a chosen colour reaches the CSS, and every part of a join line uses it", () => {
	assert.match(themeToCSS({ ...BUILTIN_THEMES[0], colors: { ...BUILTIN_THEMES[0].colors, joinHighlight: "#00aaff" } }), /--join-highlight: #00aaff;/);
	const css = fs.readFileSync(path.join(import.meta.dirname, "../client/src/styles/app.css"), "utf8");
	const rules = css.split("\n").filter((l) => /^\.(event-line|ev-seg)\.ev-join/.test(l) && /--success/.test(l));
	assert.equal(rules.length, 3);
	for (const r of rules) assert.doesNotMatch(r.replaceAll("var(--join-highlight, var(--success))", ""), /--success/, r);
});

test("every colour that follows another names one that exists", () => {
	for (const v of COLOR_VARS) if (v.follows) assert.ok(COLOR_VARS.some((x) => x.key === v.follows), v.key);
});
