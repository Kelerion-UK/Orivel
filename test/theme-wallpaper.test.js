// A theme's remote wallpaper is loaded through Orivel's /img proxy, so a shared theme can't see who views it.
import test from "node:test";
import assert from "node:assert/strict";
import { themeToCSS } from "../client/src/lib/themes.js";

const wallpaperOf = (w) => themeToCSS({ dark: true, wallpaper: w }, { allowCustomCSS: false }).match(/--wallpaper: ([^;]*);/)[1];

test("a remote wallpaper goes through the image proxy", () => {
	const css = wallpaperOf("https://tracker.example/w.jpg?id=42");
	assert.equal(css, `url("/img?url=https%3A%2F%2Ftracker.example%2Fw.jpg%3Fid%3D42")`);
	assert.doesNotMatch(css, /tracker\.example\//);
	const odd = wallpaperOf("https://e.example/a (1).png");
	assert.equal(new URL(odd.slice(5, -2), "http://x").searchParams.get("url"), "https://e.example/a (1).png");
});

test("a wallpaper on Orivel's own address is used as it is", () => {
	globalThis.location = { origin: "https://chat.example" };
	try {
		assert.equal(wallpaperOf("https://chat.example/uploads/abc/w.png"), `url("https://chat.example/uploads/abc/w.png")`);
		assert.match(wallpaperOf("https://chat.example.evil/w.png"), /^url\("\/img\?url=/);
	} finally {
		delete globalThis.location;
	}
});

test("a proxied wallpaper still can't break out of its declaration", () => {
	const css = themeToCSS({ dark: true, wallpaper: 'https://e.example/a.png")\n;}x{' }, { allowCustomCSS: false });
	assert.equal((css.match(/[{}]/g) || []).length, 2, css);
	assert.equal(wallpaperOf("https://e.example/\uD800"), "none");
	assert.equal(wallpaperOf("linear-gradient(red, blue)"), "linear-gradient(red, blue)");
});
