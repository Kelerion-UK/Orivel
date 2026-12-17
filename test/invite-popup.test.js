// Being invited to a channel shows a popup with Join (not only a line in the status window).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("an invite to you, live, opens the invite popup", () => {
	const s = src("store.js");
	assert.match(s, /msg\.type === "invite" && msg\.highlight && !m\.history && msg\.extra\?\.channel\) showInvitePopup\(buf\.netId, msg\.nick, msg\.extra\.channel\)/);
	assert.match(s, /export function showInvitePopup\(netId, nick, channel\)/);
});

test("the popup has Not now and Join channel, and Join joins that channel", () => {
	const p = src("components/NotifyPopups.vue");
	assert.match(p, /v-if="p\.invite"/);
	assert.match(p, /joinChannel\(p\.invite\.netId, p\.invite\.channel\)/);
	assert.match(p, /\$t\("Join channel"\)/);
});

test("the server marks an INVITE to you as for you (highlight) and names the channel", () => {
	const n = fs.readFileSync(path.join(import.meta.dirname, "../server/network.js"), "utf8");
	assert.match(n, /type: "invite", nick: msg\.nick, text, extra: \{ channel: p\[1\], target: p\[0\] \}, highlight: this\.isMe\(p\[0\]\)/);
});
