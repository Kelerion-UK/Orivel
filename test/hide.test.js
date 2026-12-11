import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Network } from "../server/network.js";
import { MessageStore } from "../server/storage.js";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";

function session() {
	const events = [];
	return {
		username: "alice",
		store: new MessageStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orivel-hide-")), "m.sqlite")),
		settings: {},
		server: { avatarUrl: (u) => u, webircFor: () => null },
		broadcast: (e) => events.push(e),
		save() {},
		saveSoon() {},
		raw() {},
		hasClients: () => true,
		notifyHighlight() {},
		events,
	};
}

test("Delete for me: gone from history, search and mentions, and history replay can't bring it back", async () => {
	const s = session();
	const net = new Network(s, { name: "Net", host: "127.0.0.1", nick: "alice", autoconnect: false });
	const buf = net.ensureBuffer("#chan", "channel");
	const t = Date.now() - 60_000;
	net.addMessage(buf, { id: "keep1", time: t, type: "message", nick: "bob", text: "hello there" });
	net.addMessage(buf, { id: "gone1", time: t + 1, type: "message", nick: "bob", text: "embarrassing secret alice", highlight: true });
	net.addMessage(buf, { id: "keep2", time: t + 2, type: "message", nick: "bob", text: "bye" });

	assert.deepEqual(s.store.hide("alice", net.id, buf.key, ["gone1", "nonexistent"]), ["gone1"]);
	assert.deepEqual(s.store.hide("alice", net.id, buf.key, ["gone1"]), [], "already hidden");

	const ids = () => s.store.before("alice", net.id, buf.key, Date.now() + 1000, 100).map((m) => m.id);
	assert.deepEqual(ids(), ["keep1", "keep2"]);
	assert.equal((await s.store.search("alice", { query: "secret" })).length, 0);
	assert.equal((await s.store.search("alice", { query: "from:bob" })).length, 2);
	assert.equal((await s.store.mentions("alice")).length, 0);

	// The IRC server replays the same message (chathistory after a reconnect): it stays deleted
	const before = s.events.length;
	assert.equal(net.addMessage(buf, { id: "gone1", time: t + 1, type: "message", nick: "bob", text: "embarrassing secret alice" }, { history: true }), null);
	assert.equal(s.events.length, before, "nothing re-sent to the browser");
	assert.deepEqual(ids(), ["keep1", "keep2"]);

	// Other buffers can't be used to hide messages they don't contain
	const other = net.ensureBuffer("#other", "channel");
	assert.deepEqual(s.store.hide("alice", net.id, other.key, ["keep1"]), []);
});

test("networks can be rearranged; the order is saved and sent to every open tab", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-order-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1" };
	const file = UserSession.create(path.join(home, "users"), "tester", hashPassword("s3cret!"));
	const user = JSON.parse(fs.readFileSync(file, "utf8"));
	user.networks = ["Alpha", "Bravo", "Charlie"].map((name, i) => ({ id: "n" + i, name, host: "127.0.0.1", port: 6667, nick: "t", autoconnect: false }));
	fs.writeFileSync(file, JSON.stringify(user));

	const server = new OrivelServer(config);
	const { port } = await server.listen();
	const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "tester", password: "s3cret!" }) });
	const cookie = r.headers.get("set-cookie").split(";")[0];
	const open = () =>
		new Promise((res) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
			const inbox = [];
			ws.on("message", (d) => {
				const m = JSON.parse(d);
				inbox.push(m);
				if (m.t === "init") res({ ws, inbox, init: m });
			});
		});
	try {
		const a = await open();
		const b = await open();
		assert.deepEqual(a.init.networks.map((n) => n.name), ["Alpha", "Bravo", "Charlie"]);
		a.ws.send(JSON.stringify({ t: "network-order", ids: ["n2", "n0", "bogus", "n2"] }));
		await new Promise((res) => setTimeout(res, 200));
		assert.deepEqual(b.inbox.find((m) => m.t === "network-order")?.ids, ["n2", "n0", "n1"], "other tab told; bogus ids dropped, missing ones kept");
		const c = await open();
		assert.deepEqual(c.init.networks.map((n) => n.name), ["Charlie", "Alpha", "Bravo"]);
		assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).networks.map((n) => n.name), ["Charlie", "Alpha", "Bravo"], "saved to the user file");
		for (const x of [a, b, c]) x.ws.close();
	} finally {
		await server.close();
	}
});
