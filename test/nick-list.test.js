// The list of nicks in the message box, and the @ button that opens it on phones (they have no Tab key).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dropButtonAt, matchNicks, openNickAt } from "../client/src/lib/nick-list.js";

const members = ["zed", "me", "bob", "alice", "carol", "ann"];
test("recent speakers first, each once, never yourself or people who left", () => {
	const spoke = ["carol", "gone", "me", "bob", "carol"];
	assert.deepEqual(matchNicks({ q: "", members, spoke, me: "me", all: true }), ["carol", "bob", "alice", "ann", "zed"]);
	assert.deepEqual(matchNicks({ q: "a", members, spoke, me: "me", all: true }), ["alice", "ann"]);
	assert.deepEqual(matchNicks({ q: "x", members, spoke, me: "me" }), []);
});
test("a whole big channel to scroll through, or the best few", () => {
	const many = Array.from({ length: 150 }, (_, i) => "n" + i);
	assert.equal(matchNicks({ q: "", members: many, spoke: [], me: "me", all: true }).length, 150);
	assert.equal(matchNicks({ q: "", members: many, spoke: [], me: "me" }).length, 8);
});
test("a direct message: the other person, once", () => {
	assert.deepEqual(matchNicks({ q: "bo", members: [], spoke: ["bob"], me: "me", dm: "bob" }), ["bob"]);
});

// What choosing a nick does (Composer's accept): the word from the @ to the cursor is replaced
const pick = (r, nick) => r.text.slice(0, /\S*$/.exec(r.text.slice(0, r.pos)).index) + nick + r.text.slice(r.pos);
const isNick = (w) => "alice".startsWith(w);
test("the @ never stays once a nick is chosen", () => {
	for (const [text, pos, want] of [["", 0, "alice "], ["hi ", 3, "hi alice "], ["hi", 2, "hi alice "], ["al", 2, "alice "], ["hi al", 5, "hi alice "], ["hi  there", 3, "hi alice  there"], ["@al", 3, "alice "]]) {
		const r = openNickAt(text, pos, isNick);
		assert.equal(r.text[r.at ?? 0], "@", text);
		assert.equal(pick(r, "alice "), want);
	}
});
test("nothing chosen: taking the button's @ away leaves what was typed", () => {
	for (const [text, pos] of [["", 0], ["hi ", 3], ["hi al", 5]]) {
		const r = openNickAt(text, pos, isNick);
		assert.equal(r.text.slice(0, r.at) + r.text.slice(r.at + 1), text);
	}
	assert.equal(openNickAt("@al", 3, isNick).at, null, "an @ typed by hand isn't the button's to remove");
});
test("a nick typed out by hand after the button's @ is sent without it", () => {
	const is = (w) => w === "alice";
	assert.equal(dropButtonAt("@alice: hi", 0, is), "alice: hi");
	assert.equal(dropButtonAt("ask @alice?", 4, is), "ask alice?");
	assert.equal(dropButtonAt("hello @", 6, is), "hello ");
	assert.equal(dropButtonAt("@home now", 0, is), "@home now", "not somebody here");
	assert.equal(dropButtonAt("@alice", null, is), "@alice", "typed by hand, without the button");
	assert.equal(dropButtonAt("me@alice", 2, is), "me@alice", "the text has changed since");
});
test("the message box's state classes aren't names app.css styles everywhere (.empty took the whole box apart)", () => {
	const at = (p) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", p), "utf8");
	const css = at("styles/app.css");
	const bound = /class="composer-row" :class="\{([^}]*)\}"/.exec(at("components/Composer.vue"))[1];
	const names = [...bound.matchAll(/(?:^|,)\s*'?([\w-]+)'?\s*:/g)].map((m) => m[1]);
	assert.deepEqual(names, ["with-at", "no-text"]);
	for (const n of names) assert.doesNotMatch(css, new RegExp(`(^|[},])\\s*\\.${n}\\s*[{,]`, "m"), n);
});
test("a completed nick is followed by a space and nothing else, at the start of a message too", () => {
	const src = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/Composer.vue"), "utf8");
	assert.match(src, /return \{ label: nick, user: u, nick, insert: nick \+ " " \};/);
});
test("the @ button can be switched off, on each device by itself; typing @ opens the same list either way", () => {
	const at = (p) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", p), "utf8");
	const box = at("components/Composer.vue");
	assert.match(box, /const atButton = computed\(\(\) => touch && state\.prefs\.nickButton !== false && /);
	assert.match(box, /const all = word\.startsWith\("@"\) && touch;/, "the list doesn't depend on the button");
	assert.match(at("store.js"), /\n\tnickButton: true,/);
	assert.match(at("store.js"), /nickButton: saved\.nickButton !== false,/, "remembered after a reload");
	assert.match(at("store.js"), /const DEVICE_PREFS = \[[^\]]*"nickButton"/);
});
