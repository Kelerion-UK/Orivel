// The image popup says who posted the picture and links to it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../client/src/" + p, import.meta.url), "utf8");

test("messages carry the poster's nick, and the popup reads it", () => {
	assert.match(read("components/Message.vue"), /class="msg"\s*\n\s*:data-nick="msg\.nick"/);
	const store = read("store.js");
	assert.match(store, /closest\?\.\("\.msg\[data-nick\]"\)/);
	assert.match(store, /lightboxNick = list\[i\]\.nick/, "stepping to another image updates the name");
});

test("the header link opens in another tab", () => {
	const link = read("App.vue").split("\n").find((l) => l.includes('class="lb-link"'));
	assert.match(link, /target="_blank"/);
	assert.match(link, /rel="noopener noreferrer"/);
});
