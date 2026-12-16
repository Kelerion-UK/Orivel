// Every listed language has a file (or, with base, a file of differences on top of another), and every
// translation uses only the English text's {placeholders} (it may leave one out: "one message" needs no {n}).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LANGUAGES, resolveLanguage } from "../client/src/lib/i18n.js";

const dir = path.join(import.meta.dirname, "../client/src/locales");
const ph = (s) => new Set(String(s).match(/\{\w+\}/g) || []);

test("each language has a file, and a base that exists", () => {
	for (const l of LANGUAGES) {
		if (l.code === "en-GB") continue;
		assert.ok(fs.existsSync(path.join(dir, `${l.code}.json`)), l.code);
		if (l.base) assert.ok(LANGUAGES.some((x) => x.code === l.base), `${l.code} base`);
	}
});

test("translations use only the English placeholders", () => {
	for (const f of fs.readdirSync(dir)) {
		const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
		for (const [k, v] of Object.entries(d)) if (typeof v === "string") for (const p of ph(v)) assert.ok(ph(k).has(p), `${f}: ${k} → ${p}`);
	}
});

test("Italian browsers get Italian", () => {
	assert.equal(resolveLanguage("auto", ["it-IT"]), "it");
});

test("Portuguese: Portugal gets pt-PT, Brazil and plain pt get pt-BR", () => {
	assert.equal(resolveLanguage("auto", ["pt-PT"]), "pt-PT");
	assert.equal(resolveLanguage("auto", ["pt-BR"]), "pt-BR");
	assert.equal(resolveLanguage("auto", ["pt"]), "pt-BR");
});

test("Welsh browsers get Welsh", () => {
	assert.equal(resolveLanguage("auto", ["cy-GB"]), "cy");
});

test("Dutch and Belgian-Dutch browsers get Dutch", () => {
	assert.equal(resolveLanguage("auto", ["nl-NL"]), "nl");
	assert.equal(resolveLanguage("auto", ["nl-BE"]), "nl");
});
