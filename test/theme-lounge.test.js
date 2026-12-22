// "The Lounge" built-in theme (Dec 2026): The Lounge's default look, with its dark sidebar beside a white chat.
// That needs the optional sidebar colours, which every other theme leaves alone.
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_THEMES, COLOR_VARS, themeToCSS, contrast } from "../client/src/lib/themes.js";

const lounge = BUILTIN_THEMES.find((t) => t.id === "lounge");

test("it has The Lounge's own colours", () => {
	assert.ok(lounge);
	assert.equal(lounge.name, "The Lounge");
	const c = lounge.colors;
	assert.deepEqual([c.bgSidebar, c.bg, c.text, c.link, c.mentionBg, c.mentionBorder, c.sidebarText], ["#415364", "#ffffff", "#222222", "#50a656", "#efe8dc", "#b08c4f", "#b7c5d1"]);
});

test("its sidebar colours apply to the sidebar only, and nothing else changes for other themes", () => {
	const css = themeToCSS(lounge);
	assert.match(css, /\n\.sidebar\{--text: #b7c5d1;--text-faint: #b7c5d1;--text-muted: #8a9aa9;--bg-hover: #384858;--bg-active: #303e4a;--border: #3a4b5b;color: var\(--text\);\}/);
	assert.match(css, /:root\{[^}]*--text: #222222;/);
	assert.match(css, /\.members,\.win-bar\{background:var\(--bg\);\}/); // the member list stays white, like the chat
	for (const t of BUILTIN_THEMES) if (t.id !== "lounge") assert.doesNotMatch(themeToCSS(t), /\.sidebar\{/, t.id);
	for (const k of ["sidebarText", "sidebarTextMuted", "sidebarHover", "sidebarActive", "sidebarBorder"]) assert.ok(COLOR_VARS.find((v) => v.key === k)?.follows, k);
});

test("the sidebar colours work without custom CSS, and only take real colours", () => {
	assert.match(themeToCSS(lounge, { allowCustomCSS: false }), /\.sidebar\{--text: #b7c5d1;/);
	const bad = themeToCSS({ ...lounge, colors: { ...lounge.colors, sidebarText: "red;}body{display:none" } });
	assert.doesNotMatch(bad, /display:none/);
});

test("readable: sidebar and chat text pass WCAG AA", () => {
	assert.ok(contrast(lounge.colors.sidebarText, lounge.colors.bgSidebar) >= 4.5);
	assert.ok(contrast(lounge.colors.text, lounge.colors.bg) >= 4.5);
	assert.ok(contrast(lounge.colors.text, lounge.colors.mentionBg) >= 4.5);
});
