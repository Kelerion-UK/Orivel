// Add-ons may take a notice sent to you (e.g. to show a services reply as a card); a broken one mustn't break anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { privateNotice } from "../server/addons.js";

test("the first add-on that returns true takes the notice", () => {
	const seen = [];
	const list = [{ onPrivateNotice: () => { throw new Error("boom"); } }, { onPrivateNotice: (c) => (seen.push(c.text), c.text === "take") }, {}];
	assert.equal(privateNotice({ text: "take" }, list), true);
	assert.equal(privateNotice({ text: "leave" }, list), false);
	assert.deepEqual(seen, ["take", "leave"]);
	assert.equal(privateNotice({ text: "x" }, []), false);
});

test("live private notices are offered to add-ons; a card message has its own view", () => {
	const net = fs.readFileSync(path.join(import.meta.dirname, "../server/network.js"), "utf8");
	assert.match(net, /type === "notice" && !fromMe && !history && !serverNotice && !this\.conn\.isChannel\(target\) && buf && privateNotice\(/);
	const ml = fs.readFileSync(path.join(import.meta.dirname, "../client/src/components/MessageList.vue"), "utf8");
	assert.match(ml, /it\.msg\.type === 'card' && it\.msg\.extra\?\.rows/);
});
