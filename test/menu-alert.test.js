// The phone's ☰ button shows when something new waits in a conversation you can't see.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { menuAlert } from "../client/src/lib/menu-alert.js";

const chan = (id, o = {}) => ({ id, type: "channel", unread: 0, highlights: 0, ...o });
const dm = (id, o = {}) => ({ id, type: "query", unread: 0, highlights: 0, ...o });

test("a DM or a mention elsewhere turns it red; other channel messages give the accent colour", () => {
	assert.equal(menuAlert([chan("a"), dm("b")], "a"), null);
	assert.equal(menuAlert([chan("a"), chan("c", { unread: 3 })], "a"), "new");
	assert.equal(menuAlert([chan("a"), chan("c", { unread: 3 }), dm("b", { unread: 1 })], "a"), "hl");
	assert.equal(menuAlert([chan("a"), chan("c", { unread: 2, highlights: 1 })], "a"), "hl");
});

test("the open conversation, muted ones, message requests and server windows don't count", () => {
	assert.equal(menuAlert([dm("b", { unread: 4 })], "b"), null);
	assert.equal(menuAlert([chan("a"), chan("c", { unread: 9, muted: true }), dm("x", { unread: 1, request: true })], "a"), null);
	assert.equal(menuAlert([chan("a"), { id: "s", type: "server", unread: 5, highlights: 0 }], "a"), null);
});

test("the ☰ button uses it", () => {
	const c = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/ChatView.vue"), "utf8");
	assert.match(c, /class="icon-btn mobile-only menu-btn" :class="menuAlertClass"/);
	assert.match(c, /menuAlert\(Object\.values\(state\.buffers\), state\.active\)/);
	const css = fs.readFileSync(path.join(import.meta.dirname, "../client/src/styles/app.css"), "utf8");
	assert.match(css, /\.menu-btn\.alert-hl \{ color: var\(--highlight-badge\); \}/);
});
