// Installation add-ons (client/src/lib/addons.js): nicks they mark in a line get a nick menu; a broken or absent
// add-on changes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addons, addonNicks, addonSidebar, addonUserSections, addonWindow, withAddonNicks } from "../client/src/lib/addons.js";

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

test("a nick wrapped in {…} at the start of a line is marked; elsewhere braces still count as nick characters", () => {
	const mark = (text, nick) => withAddonNicks([{ type: "text", text }], [{ nick, extra: null }]).map((s) => [s.type, s.text]);
	assert.deepEqual(mark("{DigJohn} WHOIS {dee_vee_us}D", "DigJohn"), [["text", "{"], ["addon-nick", "DigJohn"], ["text", "} WHOIS {dee_vee_us}D"]]);
	assert.deepEqual(mark("{DigJohn} WHOIS {dee_vee_us}D", "{dee_vee_us}D")[1], ["addon-nick", "{dee_vee_us}D"]);
	assert.deepEqual(mark("see {pix} here", "pix"), [["text", "see {pix} here"]], "not at the start: {pix} is another nick");
});

test("channel options come only from an add-on that recognises the line", async () => {
	const { addonChannelExtra } = await import("../client/src/lib/addons.js");
	const a = { ...relay, channelMenuExtra: { label: "Relay", items: [{ id: "cs", label: "Info", template: "/topic {channel}" }] } };
	assert.equal(addonChannelExtra({ text: "<pix> in #c", sender: "relaybot" }, [a]), a.channelMenuExtra);
	assert.equal(addonChannelExtra({ text: "<pix> in #c", sender: "someone" }, [a]), null);
	assert.equal(addonChannelExtra({ text: "x", sender: "relaybot" }, [relay]), null);
});

test("add-on windows, sidebar sections and nick menu sections", () => {
	const Win = {}, Side = {};
	const list = [{ userMenu: () => { throw new Error("broken"); } }, { sidebarSection: Side, windows: { clock: Win }, userMenu: ({ nick }) => (nick === "bob" ? { label: "Clock", items: [{ id: "x", label: "Ask the time" }] } : null) }];
	assert.equal(addonWindow("addon:clock", list), Win);
	for (const m of [null, "clock", "addon:", "addon:toString", "settings"]) assert.equal(addonWindow(m, list), null);
	assert.deepEqual(addonSidebar(list), [Side]);
	assert.deepEqual(addonUserSections({ nick: "bob" }, list).map((s) => s.id), ["addon-clock"]);
	assert.deepEqual(addonUserSections({ nick: "ann" }, list), []);
});
