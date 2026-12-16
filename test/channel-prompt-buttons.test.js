// The channel prompt's add-on options are buttons in the same row, between Cancel and Join.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/ChannelPrompt.vue"), "utf8");

test("add-on buttons sit between Cancel and Join", () => {
	const cancel = src.indexOf('$t("Cancel")');
	const extra = src.indexOf('v-for="it in p.extra?.items');
	const join = src.indexOf('$t("Join channel")');
	assert.ok(cancel > 0 && cancel < extra && extra < join);
	assert.equal(src.match(/class="row"/g).length, 2, "no separate row for them");
});

test("add-ons can put buttons in the left-click join prompt", async () => {
	const { addonPromptExtra } = await import("../client/src/lib/addons.js");
	assert.equal(addonPromptExtra([]), null, "none in a plain install");
	const item = { id: "x", label: "Info", template: "/info {channel}" };
	assert.deepEqual(addonPromptExtra([{}, { channelPromptExtra: { items: [item] } }]), { items: [item] });
});
