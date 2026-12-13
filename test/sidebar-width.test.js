import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSidebar, SIDEBAR_MIN, SIDEBAR_MAX } from "../client/src/lib/sidebar-width.js";

test("the left panel's width: 0 means the default, anything else stays within limits", () => {
	assert.equal(clampSidebar(0), 0);
	assert.equal(clampSidebar(undefined), 0);
	assert.equal(clampSidebar("junk"), 0);
	assert.equal(clampSidebar(-50), 0);
	assert.equal(clampSidebar(10), SIDEBAR_MIN);
	assert.equal(clampSidebar(300.4), 300);
	assert.equal(clampSidebar(5000), SIDEBAR_MAX);
});
