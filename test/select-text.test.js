// On a touch screen, pressing on a message opens its menu, so the phone's own text selection never starts.
// The menu's "Select text" opens the text where it does work (checked on a phone-sized screen too).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("the message menu has Select text, which opens the plain text", () => {
	const m = src("components/Message.vue");
	assert.match(m, /@click="selectText"[^>]*>.*\{\{ \$t\("Select text"\) \}\}/);
	assert.match(m, /state\.ui\.selectText = \{ text: stripFormatting\(props\.msg\.text\) \}/);
	assert.match(src("App.vue"), /<SelectText v-if="state\.ui\.selectText" \/>/);
});

test("the text sits in a read-only box, which a press on a message doesn't take over", () => {
	const s = src("components/SelectText.vue");
	assert.match(s, /<textarea ref="box" class="input select-text-box" readonly/);
	// Message.vue's press-and-hold ignores presses that start in a textarea
	assert.match(src("components/Message.vue"), /e\.target\.closest\("a, button, img, video, audio, input, textarea, \.msg-actions"\)/);
	// Copy copies the selected part when there is one
	assert.match(s, /el\.selectionEnd > el\.selectionStart \? el\.value\.slice\(el\.selectionStart, el\.selectionEnd\)/);
});
