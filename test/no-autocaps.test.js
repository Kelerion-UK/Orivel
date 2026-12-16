// Account names are case-sensitive, and a phone capitalises the first letter of a text box by itself,
// so "Alice" doesn't sign in as "alice". Boxes for names, nicks, channels, servers and masks turn that off.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const dir = path.join(import.meta.dirname, "../client/src/components");
const src = (f) => fs.readFileSync(path.join(dir, f), "utf8");
const OFF = 'autocapitalize="none" autocorrect="off" spellcheck="false"';

test("the sign-in username box isn't capitalised or corrected", () => {
	assert.match(src("Login.vue"), new RegExp(`<input id="u"[^>]*${OFF}`));
});

test("network form: server, nick, channels and ident aren't capitalised or corrected", () => {
	const f = src("NetworkForm.vue");
	for (const k of ["host", "nick", "autojoin", "username", "servers"]) assert.match(f, new RegExp(`v-model="form\\.${k}"[^>]*${OFF}`), k);
});

test("every input without spell-check also has no auto-capitals", () => {
	for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".vue"))) {
		for (const tag of src(f).match(/<input\b[^>]*spellcheck="false"[^>]*>/g) || []) assert.match(tag, /autocapitalize="none" autocorrect="off"/, `${f}: ${tag}`);
	}
});
