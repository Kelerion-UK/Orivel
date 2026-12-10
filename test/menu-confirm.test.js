import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ACTIONS, secondClickLabel } from "../client/src/lib/actions.js";

test("Kill and the bans open their dialog on the first click", () => {
	for (const id of ["kill", "kline", "gline", "zline"]) {
		const a = ACTIONS.find((x) => x.id === id);
		assert.equal(a.confirm, true, id);
		assert.equal(secondClickLabel(a), "", id);
	}
	assert.equal(secondClickLabel({ confirm: "Click again to delete it" }), "Click again to delete it");
	// The menu must go through the helper: translating `true` threw on a renamed install.
	const menu = fs.readFileSync(new URL("../client/src/components/UserMenu.vue", import.meta.url), "utf8");
	assert.ok(!menu.includes("$t(a.confirm)"));
});
