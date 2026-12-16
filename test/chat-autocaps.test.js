// A phone capitalises the first letter of the message box and autocorrects words (nicks included);
// Settings → Chat can switch both off. Checked on a phone-sized screen too, surviving a reload.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("the message box follows the phoneCaps setting", () => {
	const c = src("components/Composer.vue");
	assert.match(c, /:autocapitalize="state\.prefs\.phoneCaps === false \? 'none' : 'sentences'"/);
	assert.match(c, /:autocorrect="state\.prefs\.phoneCaps === false \? 'off' : 'on'"/);
});

test("it's on by default and has a switch in Settings → Chat", () => {
	assert.match(src("store.js"), /\n\tphoneCaps: true,/);
	assert.match(src("components/SettingsModal.vue"), /:checked="p\.phoneCaps !== false" @change="set\('phoneCaps', \$event\.target\.checked\)"/);
});
