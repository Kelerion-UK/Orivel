// Soak test: one Orivel user in many busy channels with joins/parts/quits/nick changes,
// two browser tabs attached. Reports memory, event-loop lag and database growth.
//   node scripts/soak.js [minutes=3] [channels=200] [msgs/sec=150]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import WebSocket from "ws";
import { OrivelServer, loadConfig } from "../server/index.js";
import { UserSession } from "../server/session.js";
import { hashPassword } from "../server/auth.js";
import { MockIrcd } from "../test/mock-ircd.js";

const [minutes = 3, CH = 200, RATE = 150] = process.argv.slice(2).map(Number);
const ircd = new MockIrcd();
const ircPort = await ircd.listen();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-soak-"));
loadConfig(home);
const file = UserSession.create(path.join(home, "users"), "soak", hashPassword("pw"));
const chans = Array.from({ length: CH }, (_, i) => `#chan${i}`);
const d = JSON.parse(fs.readFileSync(file, "utf8"));
d.networks = [{ id: "n1", name: "Soak", host: "127.0.0.1", port: ircPort, tls: false, nick: "me", autojoin: chans }];
fs.writeFileSync(file, JSON.stringify(d));
const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
const { port } = await server.listen();
await ircd.waitFor((m) => m.command === "JOIN", 10000);
const nicks = Array.from({ length: 400 }, (_, i) => `user${i}`);
for (const c of chans) {
	ircd.send(`:me!u@h JOIN ${c}`);
	ircd.send(`:mock.server 353 me = ${c} :me ${nicks.slice(0, 60 + Math.floor(Math.random() * 60)).join(" ")}`);
	ircd.send(`:mock.server 366 me ${c} :End of /NAMES list.`);
}
const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", body: JSON.stringify({ username: "soak", password: "pw" }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
let wsMsgs = 0;
const tabs = [0, 1].map(() => {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
	ws.on("message", () => wsMsgs++);
	return ws;
});
const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
const pick = (a) => a[Math.floor(Math.random() * a.length)];
let sent = 0;
const words = "the quick brown fox jumps over lazy dogs while me watches irc scroll by https://example.com/x".split(" ");
const traffic = setInterval(() => {
	for (let i = 0; i < RATE / 10; i++) {
		const n = pick(nicks);
		const r = Math.random();
		const c = pick(chans);
		if (r < 0.85) ircd.send(`@time=${new Date().toISOString()} :${n}!u@h PRIVMSG ${c} :${Array.from({ length: 4 + Math.floor(Math.random() * 14) }, () => pick(words)).join(" ")}`);
		else if (r < 0.9) ircd.send(`:${n}!u@h JOIN ${c}`);
		else if (r < 0.95) ircd.send(`:${n}!u@h PART ${c} :bye`);
		else if (r < 0.98) ircd.send(`:${n}!u@h QUIT :Ping timeout`);
		else ircd.send(`:${n}!u@h PRIVMSG me :hello me, a DM`);
		sent++;
	}
}, 100);
const t0 = Date.now();
const rows = [];
const sample = () => {
	const mu = process.memoryUsage();
	const db = fs.statSync(path.join(home, "messages.sqlite")).size + (fs.existsSync(path.join(home, "messages.sqlite-wal")) ? fs.statSync(path.join(home, "messages.sqlite-wal")).size : 0);
	rows.push({ min: ((Date.now() - t0) / 60000).toFixed(1), rssMB: (mu.rss / 1048576).toFixed(0), heapMB: (mu.heapUsed / 1048576).toFixed(0), lagP99ms: (lag.percentile(99) / 1e6).toFixed(1), lagMaxMs: (lag.max / 1e6).toFixed(1), ircLines: sent, wsMsgs, dbMB: (db / 1048576).toFixed(1) });
	console.log(JSON.stringify(rows.at(-1)));
	lag.reset();
};
const iv = setInterval(sample, 30000);
await new Promise((r) => setTimeout(r, minutes * 60000));
clearInterval(traffic);
clearInterval(iv);
sample();
const first = rows[0];
const last = rows.at(-1);
console.log(`\nSOAK ${minutes} min, ${CH} channels, ~${RATE} lines/s: ${sent} IRC lines in, ${wsMsgs} WebSocket messages out.`);
console.log(`RSS ${first.rssMB} → ${last.rssMB} MB, heap ${first.heapMB} → ${last.heapMB} MB, worst event-loop p99 ${Math.max(...rows.map((r) => +r.lagP99ms))} ms, DB ${last.dbMB} MB.`);
tabs.forEach((t) => t.close());
await server.close();
await ircd.close();
process.exit(0);
