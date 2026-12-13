// Two phone fixes that live in Vue components (the tests can't mount them; checked in a phone-sized
// browser too): the emoji panel closes on a tap elsewhere, and the message list keeps its bottom edge
// when its height changes (the on-screen keyboard opening).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src/components", f), "utf8");

test("the composer's emoji panel closes on a tap or click elsewhere, or Esc", () => {
	const c = src("Composer.vue");
	assert.match(c, /\[fn\]\("pointerdown", emojiOutside, true\)/);
	assert.match(c, /\[fn\]\("keydown", emojiOutside, true\)/);
	assert.match(c, /<div ref="emojiWrap"[^>]*>\s*<button[^>]*showEmoji = !showEmoji/);
	assert.match(c, /onBeforeUnmount\(\(\) => \{\s*document\.removeEventListener\("pointerdown", emojiOutside, true\)/);
});

test("the message list watches its own height, not only its content", () => {
	const m = src("MessageList.vue");
	assert.match(m, /roView = new ResizeObserver\(keepBottom\);\s*roView\.observe\(scroller\.value\)/);
	assert.match(m, /roView\?\.disconnect\(\)/);
	assert.match(m, /if \(viewH && el\.clientHeight !== viewH\) return keepBottom\(\);/);
});
