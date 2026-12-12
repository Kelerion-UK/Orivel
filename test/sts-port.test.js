// An STS upgrade to a port Node can't connect to used to throw inside the socket's close handler,
// uncaught: one IRC server could take down the whole process and every user's connections.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IrcConnection } from "../server/irc/connection.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function plainConn(sts) {
	const c = Object.create(IrcConnection.prototype);
	c.caps = { available: new Map([["sts", sts]]) };
	Object.defineProperty(c, "usingTls", { value: false });
	c.socket = { destroyed: 0, destroy() { this.destroyed++; } };
	c.events = [];
	c.emit = (ev, v) => c.events.push([ev, v]);
	return c;
}

test("STS: an out-of-range or malformed port is ignored, not followed", () => {
	for (const bad of ["99999", "0", "65536", "abc", "-1", "6697x", "1e3"]) {
		const c = plainConn(`port=${bad}`);
		c.handleSts();
		assert.equal(c.stsReconnect, undefined, bad);
		assert.equal(c.socket.destroyed, 0, `${bad}: the plaintext link stays up`);
		assert.ok(c.events.some(([ev, v]) => ev === "notice-local" && /invalid port/.test(v)), `${bad}: the user is told`);
		assert.ok(!c.events.some(([ev]) => ev === "sts"), `${bad}: no policy`);
	}
	const ok = plainConn("port=6697");
	ok.handleSts();
	assert.deepEqual(ok.stsReconnect, { port: 6697 });
	assert.equal(ok.socket.destroyed, 1);
	assert.deepEqual(ok.events.find(([ev]) => ev === "sts")[1], { port: 6697, duration: null });
});

test("STS: a server advertising port=99999 doesn't crash the process", async () => {
	const ircd = new MockIrcd({ caps: "message-tags sts=port=99999" });
	const port = await ircd.listen();
	const c = new IrcConnection({ host: "127.0.0.1", port, tls: false, nick: "K" });
	const notices = [];
	c.on("notice-local", (t) => notices.push(t));
	c.on("error", () => {});
	try {
		c.connect();
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 3000);
		await wait(200);
		assert.ok(notices.some((t) => /invalid port \(99999\)/.test(t)));
		assert.ok(c.socketReady, "still connected over plaintext");
	} finally {
		c.quit?.("bye");
		c.stopped = true;
		c.socket?.destroy();
		await ircd.close();
	}
});
