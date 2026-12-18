// Each highlight rule can have its own colour; without one the theme's is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeRules } from "../server/highlight.js";
import { compileColours } from "../client/src/lib/rule-mentions.js";

const hit = (text, extra = {}) => ({ text, nick: "bob", highlight: true, ...extra });

test("only a plain hex colour is kept", () => {
	const color = (c) => normalizeRules([{ pattern: "x", color: c }])[0].color;
	assert.equal(color("#FF8800"), "#ff8800");
	for (const bad of ["red", "#fff", "#ff8800;background:url(//evil)", "url(x)", "", null, undefined, {}, 5]) assert.equal(color(bad), undefined, String(bad));
	assert.equal("color" in normalizeRules([{ pattern: "x" }])[0], false);
});

test("a message takes the colour of the first matching rule that has one", () => {
	const of = compileColours([
		{ pattern: "plain" },
		{ pattern: "deploy", color: "#ff0000" },
		{ pattern: "server", color: "#00ff00" },
		{ pattern: "ops", color: "#0000ff", channels: "#ops", network: "n1" },
		{ pattern: "off", color: "#123456", enabled: false },
	]);
	assert.equal(of(hit("plain deploy on the server"), "#a", "n1"), "#ff0000");
	assert.equal(of(hit("the server"), "#a", "n1"), "#00ff00");
	assert.equal(of(hit("plain"), "#a", "n1"), null, "no colour: the theme's");
	assert.equal(of(hit("ops"), "#ops", "n1"), "#0000ff");
	assert.equal(of(hit("ops"), "#a", "n1"), null, "another channel");
	assert.equal(of(hit("ops"), "#ops", "n2"), null, "another network");
	assert.equal(of(hit("off"), "#a", "n1"), null, "switched off");
	assert.equal(of(hit("deploy", { highlight: false }), "#a", "n1"), null, "not highlighted (e.g. from an excluded bot)");
	assert.equal(compileColours(undefined)(hit("deploy"), "#a", "n1"), null);
});
