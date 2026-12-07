// Predictive text (client/src/lib/predict.js): a ranked dictionary plus counting what's said here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Predictor, decodeWordlist, applySuggestion } from "../client/src/lib/predict.js";

const DICT = fs.readFileSync(new URL("../client/src/assets/words-en.txt", import.meta.url), "utf8");
const words = (list) => list.map((s) => s.word);
const fresh = () => {
	const p = new Predictor();
	p.setDictionary(DICT);
	return p;
};

test("the bundled dictionary decodes, with common words in the top level", () => {
	const all = decodeWordlist(DICT);
	assert.ok(all.length > 40000);
	const the = all.find((w) => w.word === "the");
	assert.equal(the.tier, 10);
	assert.ok(all.some((w) => w.word === "colour"), "British spellings");
	assert.ok(all.some((w) => w.word === "don't"), "contractions");
	assert.ok(!all.some((w) => w.word.endsWith("'s")), "no possessives");
});

test("completes words from the dictionary, most common first", () => {
	const p = fresh();
	const s = words(p.suggest("I was driv"));
	assert.ok(s.includes("driving") || s.includes("drive"), s.join());
	assert.equal(words(p.suggest("/jo")).length, 0, "not inside commands");
	assert.equal(words(p.suggest("")).length, 0);
});

test("learns this server's words, and how they're capitalised", () => {
	const p = fresh();
	for (let i = 0; i < 6; i++) p.learn("Yes Master, I will wait for you Master");
	p.learn("thank you Sir");
	p.learn("Sir, may I speak?");
	assert.equal(p.suggest("yes mas")[0].word, "Master", "the server's word and capitalisation win");
	assert.deepEqual(p.suggest("yes master")[0], { word: "Master", kind: "case" }, "typed in lower case: the usual form is offered");
	assert.equal(words(p.suggest("thank you si"))[0], "Sir");
});

test("next word: what usually follows, once it's a habit", () => {
	const p = fresh();
	p.learn("I was driving my car to work");
	assert.deepEqual(p.suggest("I was driving my "), [], "once isn't a habit");
	p.learn("driving my car again today");
	assert.equal(p.suggest("I was driving my ")[0]?.word, "car");
	assert.equal(p.suggest("I was driving my ")[0]?.kind, "next");
	assert.deepEqual(p.suggest("I was driving my car. "), [], "not across a sentence end");
});

test("spelling fixes for words it doesn't know", () => {
	const p = fresh();
	const s = p.suggest("I recieve");
	assert.ok(words(s).includes("receive"), words(s).join());
	assert.equal(s.find((x) => x.word === "receive").kind, "fix");
	assert.ok(!p.suggest("the").some((x) => x.kind === "fix"), "no fixes for a real word");
});

test("keeps the shape of what was typed", () => {
	const p = fresh();
	assert.ok(/^[A-Z]/.test(p.suggest("Hel")[0].word), "capital first letter stays");
	assert.ok(p.suggest("HEL")[0].word === p.suggest("HEL")[0].word.toUpperCase(), "ALL CAPS stays");
	assert.equal(applySuggestion("I was driv", "driving"), "I was driving ");
	assert.equal(applySuggestion("my ", "car"), "my car ");
});

test("URLs aren't learned as words", () => {
	const p = new Predictor();
	p.learn("look at https://example.com/zxqvword please");
	assert.ok(!p.learned.has("zxqvword"));
	assert.ok(p.learned.has("please"));
});
