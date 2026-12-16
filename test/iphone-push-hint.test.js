// In a Safari tab on an iPhone there is no Notification at all, so the switch is greyed out. The hint
// must say why (add to Home Screen) rather than the generic "can't show notifications".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("with no notifications in the browser, the push hint gives the reason push isn't available", () => {
	assert.match(src("components/SettingsModal.vue"), /notifPerm === 'unsupported'">\{\{ push\.support\.ok \? \$t\("This browser can't show notifications\."\) : \$t\(push\.support\.why\) \}\}/);
	assert.match(src("lib/push.js"), /iPad\|iPhone\|iPod.*Add to Home Screen/);
});
