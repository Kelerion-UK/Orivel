// Up-arrow recall, change the command (the list offers it), → to the end, Enter: Enter used to take the
// stale suggestion and jump the cursor back to the command instead of sending. Moving the cursor re-checks it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/Composer.vue"), "utf8");

test("moving the cursor with ← → Home End re-checks the completion list", () => {
	const fn = src.slice(src.indexOf("function onCaretMove"), src.indexOf("\n}\n", src.indexOf("function onCaretMove")));
	assert.match(fn, /if \(ac\.value && e\?\.key !== "ArrowUp" && e\?\.key !== "ArrowDown"\) updateAutocomplete\(\);/);
	assert.match(src, /@keyup="onCaretMove"/);
	assert.match(src, /@click="\(ac = null\)/, "a click closes it too");
});
