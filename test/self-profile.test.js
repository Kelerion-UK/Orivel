// Your own avatar and colour in the chat come from the saved profile when the page's user table lacks them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withSelfProfile } from "../client/src/lib/self-profile.js";

const own = { avatar: "https://irc.example:9001/uploads/av-x/avatar.webp?v=1", color: "#ff00aa", pronouns: "she/her" };
const origin = "https://irc.example:9001";

test("no entry at all: the saved profile gives the avatar and colour", () => {
	const u = withSelfProfile(null, "amara", own, origin);
	assert.equal(u.avatar, "/uploads/av-x/avatar.webp?v=1");
	assert.equal(u.meta.color, "#ff00aa");
	assert.equal(u.nick, "amara");
});

test("an entry without the profile is filled in; what IRC reported wins", () => {
	const u = withSelfProfile({ nick: "amara", meta: { color: "#00ff00" }, avatar: null, online: true }, "amara", own, origin);
	assert.equal(u.meta.color, "#00ff00", "IRC's value wins");
	assert.equal(u.meta.pronouns, "she/her");
	assert.equal(u.avatar, "/uploads/av-x/avatar.webp?v=1");
	assert.equal(u.online, true, "the rest of the entry is kept");
});

test("a complete entry is returned as it is; nothing to add means nothing changes", () => {
	const full = { nick: "amara", meta: { ...own }, avatar: "/uploads/av-x/avatar.webp?v=1" };
	assert.equal(withSelfProfile(full, "amara", own, origin), full);
	assert.equal(withSelfProfile(null, "amara", {}, origin), null);
	assert.equal(withSelfProfile(null, "amara", undefined, origin), null);
});

test("an avatar on another site isn't loaded directly: only this server's own uploads", () => {
	const u = withSelfProfile(null, "amara", { avatar: "https://elsewhere.example/me.png", color: "#123456" }, origin);
	assert.equal(u.avatar, null, "third-party images go through the server's own handling, not straight from the page");
	assert.equal(u.meta.color, "#123456");
});
