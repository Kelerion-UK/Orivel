// Another Orivel user's own saved profile beats an older avatar from IRC: metadata changes only reach people who
// share a channel, so someone who changed their avatar while you weren't in one stayed stale (Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "../server/network.js";

const view = (u, peer) =>
	Network.prototype.userView.call(
		{ isMe: (n) => n === "me", config: {}, session: { server: { peerMetadata: () => peer, avatarUrl: (x) => x || null } } },
		{ nick: "amara", user: "amara", host: "h", meta: u },
	);

test("a peer's current avatar replaces a stale one from IRC", () => {
	const v = view({ avatar: "https://x/uploads/a/avatar.webp?v=1" }, { avatar: "https://x/uploads/a/avatar.webp?v=2" });
	assert.equal(v.avatar, "https://x/uploads/a/avatar.webp?v=2");
	assert.equal(v.avatarSource, "orivel");
});

test("same avatar from both: it's IRC's; no peer: IRC's; peer without one: IRC's stays", () => {
	assert.equal(view({ avatar: "A" }, { avatar: "A" }).avatarSource, "metadata");
	assert.equal(view({ avatar: "A" }, null).avatar, "A");
	assert.equal(view({ avatar: "A" }, { avatar: "" }).avatar, "A");
	assert.equal(view({}, { avatar: "B" }).avatar, "B");
});
