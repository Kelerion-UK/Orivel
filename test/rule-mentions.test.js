// Settings → Notifications: each highlight rule shows how many of your recent mentions it matches, and that
// number opens Mentions filtered to them. The browser works it out with the server's own matcher.
import { test } from "node:test";
import assert from "node:assert/strict";
import { countByRule, mentionMatches } from "../client/src/lib/rule-mentions.js";

const rule = (id, pattern, extra = {}) => ({ id, pattern, match: "word", caseSensitive: false, network: null, channels: "", enabled: true, ...extra });
const m = (text, { nick = "amy", buffer = "#chat", netId = "n1" } = {}) => ({ netId, buffer, msg: { text, nick } });

test("counts each rule's own matches, not your nick's", () => {
	const res = [m("Lumen is up"), m("lumen again"), m("hope so"), m("Kelerion: hi")];
	const rules = [rule("a", "Lumen"), rule("b", "hope"), rule("c", "Surfeit"), rule("d", "Lumen", { enabled: false }), rule("e", "  ")];
	assert.deepEqual(countByRule(rules, res), { a: 2, b: 1, c: 0, d: 2 });
});

test("respects the rule's network and channels, and 'never highlight from'", () => {
	const r = rule("a", "Lumen", { network: "n2", channels: "#ops" });
	assert.equal(mentionMatches(r, m("Lumen", { netId: "n2", buffer: "#ops" })), true);
	assert.equal(mentionMatches(r, m("Lumen", { netId: "n1", buffer: "#ops" })), false);
	assert.equal(mentionMatches(r, m("Lumen", { netId: "n2", buffer: "#chat" })), false);
	assert.equal(mentionMatches(rule("b", "Lumen"), m("Lumen", { nick: "ChanServ" }), ["*Serv"]), false);
});
