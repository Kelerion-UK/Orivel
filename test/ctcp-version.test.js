// The CTCP VERSION answer is set in config.json ("ctcpVersion", and "guest.ctcpVersion" for guests).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "./mock-ircd.js";

const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("CTCP VERSION answer comes from the config", async () => {
	const ircd = new MockIrcd();
	const ircPort = await ircd.listen();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-ver-"));
	loadConfig(home);
	const file = UserSession.create(path.join(home, "users"), "alice", hashPassword("pw"));
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	data.networks = [{ id: "n1", name: "Mock", host: "127.0.0.1", port: ircPort, tls: false, nick: "Kel" }];
	fs.writeFileSync(file, JSON.stringify(data));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	await server.listen();
	try {
		await ircd.waitFor((m) => m.command === "CAP" && m.params[0] === "END", 4000);
		await wait(300);
		const ask = async (verb) => {
			const n = ircd.received.length;
			ircd.send(`:bob!b@h PRIVMSG Kel :\x01${verb}\x01`);
			await wait(250);
			return ircd.received.slice(n).find((m) => m.command === "NOTICE" && m.params[0] === "bob")?.params[1];
		};
		assert.match(await ask("VERSION"), /^\x01VERSION Orivel IRC/, "the default");
		server.config.ctcpVersion = "Example Chat web client {version}\x01\t";
		assert.equal(await ask("VERSION"), `\x01VERSION Example Chat web client ${server.version}\x01`, "{version} filled in, control characters dropped");
		server.config.ctcpVersion = "";
		assert.equal(await ask("VERSION"), undefined, "empty: no answer");
		assert.equal(await ask("CLIENTINFO"), "\x01CLIENTINFO ACTION CLIENTINFO PING TIME\x01", "and VERSION isn't offered (nor ORIVEL: over-IRC signals are off)");
	} finally {
		await server.close();
		await ircd.close();
	}
});
