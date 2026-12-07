// Right-click a name → Colour: your own pick for someone (or yourself), shown only in your Orivel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bindNickPrefs, customNickColor, nickColor, nickStyle } from "../client/src/lib/format.js";

test("your colour for a nick wins, even with coloured nicks off", () => {
	const prefs = { nickColors: true, nickColorOverrides: { "kel{": "#e5484d" } };
	bindNickPrefs(() => prefs);
	// IRC casemapping: Kel[ and kel{ are the same nick
	assert.equal(customNickColor("Kel["), "#e5484d");
	assert.equal(nickColor("KEL{"), "#e5484d");
	assert.deepEqual(nickStyle("kel{", "#00ff00"), { color: "#e5484d" }, "beats their profile colour");
	assert.deepEqual(nickStyle("bob", "#00ff00"), { color: "#00ff00" }, "others keep their profile colour");
	assert.match(nickStyle("bob").color, /^hsl\(/);
	prefs.nickColors = false;
	assert.equal(nickStyle("bob"), null);
	assert.deepEqual(nickStyle("Kel{"), { color: "#e5484d" }, "still shown: you picked it");
	prefs.nickColorOverrides = { bob: "red; background:url(x)" };
	assert.equal(customNickColor("bob"), null, "only #rrggbb is used");
	bindNickPrefs(() => ({}));
});
