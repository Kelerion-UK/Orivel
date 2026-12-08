// Installation add-ons (client/src/lib/addons.js): nicks they mark in a line get a nick menu; a broken or absent
// add-on changes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addons, addonNicks, withAddonNicks } from "../client/src/lib/addons.js";

const relay = {
	// a made-up add-on: lines from "relaybot" look like "<nick> text"
	nicksInText: ({ text, sender }) => (sender === "relaybot" ? [/^<([^>]+)>/.exec(text)?.[1]].filter(Boolean) : []),
	menuExtra: { label: "Relay", items: [{ id: "r-whois", label: "WHOIS", template: "/whois {nick}" }] },
};

test("no add-ons outside a Vite build: nothing marked", () => {
	assert.deepEqual(addons, []);
	assert.deepEqual(addonNicks({ text: "<a> hi", sender: "relaybot" }), []);
});

test("an add-on marks nicks in its lines only, each once, with its menu section", () => {
	assert.deepEqual(addonNicks({ text: "<pixie> hi", sender: "relaybot" }, [relay]), [{ nick: "pixie", extra: relay.menuExtra }]);
	assert.deepEqual(addonNicks({ text: "<pixie> hi", sender: "someone" }, [relay]), []);
	const broken = { nicksInText: () => { throw new Error("boom"); } };
	assert.deepEqual(addonNicks({ text: "<pixie> hi", sender: "relaybot" }, [broken, relay]).map((m) => m.nick), ["pixie"], "a broken add-on is skipped");
});

test("the nick becomes its own segment, as a whole word only", () => {
	const segs = withAddonNicks([{ type: "text", text: "<pix> pixie and pix" }], [{ nick: "pix", extra: null }]);
	assert.deepEqual(segs.map((s) => [s.type, s.text]), [["text", "<"], ["addon-nick", "pix"], ["text", "> pixie and pix"]]);
	const link = [{ type: "url", text: "https://pix.example" }, { type: "text", text: " pix" }];
	assert.deepEqual(withAddonNicks(link, [{ nick: "pix", extra: null }]).map((s) => s.type), ["url", "text", "addon-nick"], "never inside a link");
});
