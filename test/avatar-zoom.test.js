// The WHOIS card's avatar did nothing when clicked while the profile card's opened the bigger picture (Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src/components", f), "utf8");
const avatarTag = (f) => /<Avatar\b[\s\S]*?\/>/.exec(read(f))[0];

test("the profile card and the WHOIS card both open the bigger picture", () => {
	for (const f of ["UserCard.vue", "WhoisCard.vue"]) assert.match(avatarTag(f), /\szoom\s/, f);
});

test("avatars that open the profile card don't also enlarge", () => {
	for (const f of ["Message.vue", "ChatView.vue"]) assert.doesNotMatch(avatarTag(f), /\szoom\s/, f);
});

test("only a real, loaded picture can be enlarged", () => {
	assert.match(read("Avatar.vue"), /canZoom = computed\(\(\) => props\.zoom && !!showImg\.value\)/);
});
