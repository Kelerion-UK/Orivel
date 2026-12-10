import { test } from "node:test";
import assert from "node:assert/strict";
import { Network } from "../server/network.js";

function net() {
	const sent = [];
	const n = new Network({ username: "a", store: null, settings: {}, server: { webircFor: () => null }, broadcast() {}, save() {} }, { name: "N", host: "h", nick: "a", autoconnect: false });
	n.conn = { registered: true, isupport: new Map([["CHANMODES", "beI,k,l,imnpst"]]), raw: (c, p) => sent.push([c, ...p]) };
	return { n, sent };
}
const line = (command, ...params) => ({ command, params: ["a", ...params], tags: {} });

test("a ban list is gathered for the window and not printed", async () => {
	const { n, sent } = net();
	const asked = n.channelList({ type: "channel", name: "#C" }, "b");
	assert.deepEqual(sent[0], ["MODE", "#C", "+b"]);
	assert.equal(n.collectList(line("367", "#c", "*!*@bad", "op", "1700000000")), true);
	assert.equal(n.collectList(line("367", "#other", "x!y@z")), false);
	assert.equal(n.collectList(line("368", "#c", "End of channel ban list")), true);
	assert.deepEqual(await asked, { entries: [{ mask: "*!*@bad", by: "op", at: 1700000000000 }] });
	assert.equal(n.collectList(line("367", "#c", "later")), false, "a /mode you type yourself is shown as usual");
});

test("refused lists report why; unsupported ones aren't asked for", async () => {
	const { n, sent } = net();
	const asked = n.channelList({ type: "channel", name: "#c" }, "e");
	n.collectList(line("482", "#c", "You're not channel operator"));
	assert.deepEqual(await asked, { error: "You're not channel operator" });
	n.conn.isupport.set("CHANMODES", "b,k,l,imnst");
	assert.deepEqual(n.listModes(), ["b"]);
	assert.ok((await n.channelList({ type: "channel", name: "#c" }, "I")).error);
	assert.equal(sent.length, 1);
});
