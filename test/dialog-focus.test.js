// Opening search (or Ctrl+K) puts the cursor in its box; closing gives it back to the message box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL("../client/src/" + f, import.meta.url), "utf8");
// The two functions alone: the rest of the file needs a browser
const src = read("lib/dialog-focus.js").replace(/^import .*$/gm, "").replace(/export function useDialogFocus[\s\S]*$/, "");
const load = () => import("data:text/javascript," + encodeURIComponent(src + `\n//${Math.random()}`));

function page() {
	const doc = { body: { focus() {} }, current: null, first: null, querySelector: (s) => (s.startsWith(".tile-pane.current") ? doc.current : doc.first) };
	doc.activeElement = doc.body;
	const el = (inModal = false, tagName = "TEXTAREA") => ({ tagName, isConnected: true, closest: () => inModal || null, focus() { doc.activeElement = this; }, remove() { this.isConnected = false; if (doc.activeElement === this) doc.activeElement = doc.body; } });
	return { doc, el };
}

test("the cursor moves to the window's box and back", async () => {
	const { takeFocus, giveBack } = await load();
	const { doc, el } = page();
	const [composer, search, jump] = [el(), el(true), el(true)];
	composer.focus();
	takeFocus(search, doc);
	assert.equal(doc.activeElement, search);
	takeFocus(jump, doc); // one window opened from the other
	search.remove();
	giveBack(doc);
	assert.equal(doc.activeElement, jump, "the window still open keeps it");
	jump.remove();
	giveBack(doc);
	assert.equal(doc.activeElement, composer);
});

test("a conversation opened from the window keeps the cursor", async () => {
	const { takeFocus, giveBack } = await load();
	const { doc, el } = page();
	const [old, search, next] = [el(), el(true), el()];
	old.focus();
	takeFocus(search, doc);
	old.remove();
	search.remove();
	next.focus();
	giveBack(doc);
	assert.equal(doc.activeElement, next);
});

test("opened with a button: the cursor goes to the current message box, not the button", async () => {
	const { takeFocus, giveBack } = await load();
	const { doc, el } = page();
	const [button, search] = [el(false, "BUTTON"), el(true)];
	[doc.first, doc.current] = [el(), el()];
	for (const want of [doc.current, doc.first]) {
		button.focus();
		takeFocus(search, doc);
		doc.activeElement = doc.body; // the window is gone
		giveBack(doc);
		assert.equal(doc.activeElement, want);
		doc.current = null; // no panes side by side
	}
});

test("search and the jump box use it, not autofocus", () => {
	for (const f of ["SearchModal", "QuickSwitcher"]) {
		const s = read(`components/${f}.vue`);
		assert.match(s, /useDialogFocus\(box\)/);
		assert.match(s, /ref="box"/);
		assert.doesNotMatch(s, /autofocus/);
	}
	assert.match(read("components/QuickSwitcher.vue"), /"Enter"\) \{\s*e\.preventDefault\(\)/); // no blank line in the message box
});
