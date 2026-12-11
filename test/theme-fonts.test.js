// Theme fonts: the bundled ones are real files, and no theme value can break out of its CSS declaration.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { BUILTIN_THEMES, FONT_UI, FONT_MONO, themeToCSS, safeFont } from "../client/src/lib/themes.js";

const fontsCss = readFileSync(new URL("../client/src/styles/fonts.css", import.meta.url), "utf8");
const families = new Set([...fontsCss.matchAll(/font-family: '([^']+)'/g)].map((m) => m[1]));

test("every font file named in fonts.css exists", () => {
	const urls = [...fontsCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
	assert.ok(urls.length > 50);
	for (const u of urls) {
		assert.match(u, /\.woff2$/, u);
		assert.ok(existsSync(new URL(u, new URL("../client/src/styles/", import.meta.url))), u);
	}
});

test("each font choice is bundled or a system stack, and passes the font check", () => {
	for (const f of [...FONT_UI, ...FONT_MONO]) {
		assert.equal(safeFont(f.value, null), f.value, f.label);
		const first = f.value.split(",")[0].trim().replace(/^"|"$/g, "");
		if (!/system|ui-monospace|Charter|SF Pro/.test(first)) assert.ok(families.has(first), `${f.label}: ${first} not bundled`);
	}
	assert.ok(families.has("Nunito") && families.has("JetBrains Mono"), "fallbacks named by older stacks are bundled");
});

test("hostile theme values can't add CSS rules or load remote files", () => {
	const evil = {
		dark: true,
		fontUi: "x;}body{background:url(https://evil.example/t)}",
		fontMono: 'a"}*{x:y',
		radius: "1px;}*{",
		fontSize: "15px}",
		blur: "0;}x{",
		wallpaperDim: "1;}x{",
		colors: { bg: "red;}*{color:red", text: "#fff", "x;}y{": "#000" },
		wallpaper: "linear-gradient(red,blue);}body{background:url(https://evil.example/w)",
	};
	const css = themeToCSS(evil, { allowCustomCSS: false });
	assert.equal((css.match(/[{}]/g) || []).length, 2, css);
	assert.doesNotMatch(css, /evil\.example/);
	assert.match(css, /--font-ui: system-ui/);
	const url = themeToCSS({ dark: true, wallpaper: 'https://e.example/a.png")\n;}x{' }, { allowCustomCSS: false });
	assert.equal((url.match(/[{}]/g) || []).length, 2, url);
});

test("built-in themes come out unchanged", () => {
	for (const t of BUILTIN_THEMES) {
		const css = themeToCSS(t, { allowCustomCSS: false });
		for (const [k, v] of Object.entries(t.colors)) assert.ok(css.includes(`: ${v};`), `${t.id} ${k}`);
		assert.ok(css.includes(`--font-ui: ${t.fontUi};`), t.id);
		if (t.wallpaper) assert.ok(css.includes(`--wallpaper: ${t.wallpaper};`), t.id);
	}
});
