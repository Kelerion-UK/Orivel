import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SETTINGS_INDEX, searchSettings } from "../client/src/lib/settingsIndex.js";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");
const shown = (label, text) => text.includes(`$t("${label}")`) || text.includes(`$t('${label.replace(/'/g, "\\'")}')`) || text.includes(`label: /* i18n */ "${label}"`);

test("everything the settings search offers is really on screen under that name", () => {
	const settings = ["SettingsModal", "HighlightRules", "HideRules", "IgnoreList", "AccountSecurity", "SignedInDevices", "MyUploads", "ThemeEditor"].map((n) => src(`components/${n}.vue`)).join("\n");
	const network = src("components/NetworkForm.vue");
	const menus = src("lib/chatMenu.js") + src("components/Message.vue");
	for (const e of SETTINGS_INDEX) assert.ok(shown(e.label, e.network ? network : e.menu ? menus : settings), `"${e.label}" isn't there any more`);
});

test("search matches any wording, all words, and only what this person has", () => {
	const t = (x) => x;
	assert.ok(searchSettings("2fa", t).some((e) => e.label === "Two-factor sign-in codes"));
	assert.ok(searchSettings("UNIGNORE", t).some((e) => e.tab === "privacy"));
	assert.ok(searchSettings("do not disturb", t).some((e) => e.label === "Quiet hours"));
	assert.deepEqual(searchSettings("   ", t), []);
	assert.deepEqual(searchSettings("password", t, (e) => !e.account), []);
});
