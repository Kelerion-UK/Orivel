// Findings from the pre-release security review (2026-12): hostile web pages, hostile IRC lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { metaTags, titleOf, decodeEntities } from "../server/preview.js";
import { parse, serialize } from "../server/irc/parser.js";
import { isPrivateAddress } from "../server/util.js";

const PAGE = 768_000; // what Orivel reads of a page

test("link previews: a hostile page can't freeze the server (time grows in step with the page)", () => {
	const hostile = {
		"unclosed <meta": "<meta x".repeat(PAGE / 7),
		"unclosed <title": "<title>".repeat(PAGE / 7),
		"one huge <meta": "<meta " + "a".repeat(PAGE) + ">",
		"many long attributes": ('<meta content="' + "x".repeat(1500) + '" a=b ').repeat(PAGE / 1520) + ">",
	};
	for (const [name, html] of Object.entries(hostile)) {
		const t0 = performance.now();
		metaTags(html);
		titleOf(html);
		const ms = performance.now() - t0;
		// the old patterns took ~30 s each on these; linear scanning takes a few ms
		assert.ok(ms < 500, `${name}: ${ms.toFixed(0)} ms`);
	}
});

test("link previews: ordinary pages still give their title and Open Graph tags", () => {
	const html = `<html><head><title>Plain &amp; simple</title>
		<meta property="og:title" content="The &quot;real&quot; title" />
		<META NAME='twitter:image' content='https://example.com/i.png'>
		<meta name="description" content=caf&#233;></head><body>x</body></html>`;
	const m = metaTags(html);
	assert.equal(m["og:title"], 'The "real" title');
	assert.equal(m["twitter:image"], "https://example.com/i.png");
	assert.equal(m.description, "café");
	assert.equal(decodeEntities(titleOf(html)), "Plain & simple");
	assert.equal(Object.getPrototypeOf(m), null);
});

test("entities outside Unicode don't throw (they used to end the preview)", () => {
	assert.equal(decodeEntities("a&#99999999;b&#xD800;c&#x1F600;"), "a�b�c😀");
});

test("IRC tags: names from the server can't collide with Object's own properties", () => {
	const m = parse("@__proto__=x;constructor=y;toString :a!b@c PRIVMSG #c :hi");
	assert.equal(Object.getPrototypeOf(m.tags), null);
	assert.equal(m.tags.__proto__, "x");
	assert.equal(m.tags.constructor, "y");
	assert.equal(m.tags.toString, "");
	assert.equal(parse(":a PRIVMSG #c :hi").tags.constructor, undefined);
});

test("serialising: a middle parameter can't carry a space or a leading ':' (would shift the rest)", () => {
	assert.equal(serialize("PRIVMSG", ["bob #ops", "hi there"]), "PRIVMSG bob#ops :hi there");
	assert.equal(serialize("PRIVMSG", [":bob", ":hi"]), "PRIVMSG bob ::hi");
	assert.equal(serialize("MODE", ["#c", "+o", "nick"]), "MODE #c +o nick");
	assert.equal(serialize("PRIVMSG", ["a\r\nQUIT", "x\ny"]), "PRIVMSG aQUIT :x y", "no line breaks: still one command");
});

test("SSRF: the local-use NAT64 range is private too", () => {
	assert.equal(isPrivateAddress("64:ff9b:1::a00:1"), true);
	assert.equal(isPrivateAddress("64:ff9b::7f00:1"), true, "well-known NAT64 of 127.0.0.1, as before");
	assert.equal(isPrivateAddress("2606:4700::1111"), false);
});
