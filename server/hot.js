// Hot updates: move a running Orivel process onto new code without dropping IRC connections.
//
// How it works. A release lives in its own folder (/opt/orivel/releases/<version>), so importing
// the new release loads a completely separate copy of every module. This file, from the NEW
// release, then walks the live objects (server → sessions → networks → IRC connections, the
// message store, TLS and text-log managers) and points each one at the new code with
// Object.setPrototypeOf. All of Orivel's state lives on those objects; all of its behaviour lives
// in the class prototypes, and every socket/timer/event handler only forwards to a method
// (`(x) => this.onData(x)`), so after the swap the existing IRC sockets — TLS included — carry on,
// now running the new code. Browser tabs are asked to reconnect so they pick up the new
// interface; that's invisible on IRC.
//
// What can't be done this way, and needs a (graceful) restart instead:
//   - a Node.js / OpenSSL / SQLite update (that is the process itself);
//   - a release whose HOT_ABI says the shape of the live objects changed incompatibly.
// Anything that fails the checks below is rolled back to the old code before returning.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { OrivelServer } from "./index.js";
import { UserSession } from "./session.js";
import { Network } from "./network.js";
import { IrcConnection } from "./irc/connection.js";
import { MessageStore } from "./storage.js";
import { TlsManager } from "./tls.js";
import { TextLogWriter } from "./textlog.js";
import { RateLimiter } from "./auth.js";
import { GuestSession } from "./guest.js";
import { startControl, stopControl } from "./control.js";

/**
 * Bump when a release changes live state in a way older objects can't be upgraded from in place
 * (renamed fields, different Map contents…). Releases list the ABIs they can adopt from.
 */
export { HOT_ABI } from "./abi.js";
import { HOT_ABI } from "./abi.js";
export const ADOPTS_FROM = [1];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

/** Everything live, grouped by the class it should become. */
function collect(server) {
	const groups = new Map([
		[OrivelServer, [server]],
		[UserSession, []],
		[GuestSession, []],
		[Network, []],
		[IrcConnection, []],
		[MessageStore, [server.store].filter(Boolean)],
		[TlsManager, [server.tls].filter(Boolean)],
		[TextLogWriter, [server.textlog].filter(Boolean)],
		[RateLimiter, [server.loginLimiter, server.accountLimiter].filter(Boolean)],
	]);
	for (const s of [...server.sessions.values(), ...(server.guests?.values() || [])]) {
		groups.get(s.guest ? GuestSession : UserSession).push(s);
		if (s.store && s.store !== server.store) groups.get(MessageStore).push(s.store);
		for (const n of s.networks.values()) {
			groups.get(Network).push(n);
			if (n.conn) groups.get(IrcConnection).push(n.conn);
		}
	}
	return groups;
}

/** Snapshot of what must still be true after the swap. */
function liveState(server) {
	const nets = [];
	for (const s of [...server.sessions.values(), ...(server.guests?.values() || [])])
		for (const n of s.networks.values()) nets.push({ n, sock: n.conn?.socket || null, open: !!(n.conn?.socket && !n.conn.socket.destroyed), status: n.status });
	return { nets, listening: !!server.http?.listening };
}

function wireHttp(server) {
	const h = server.http;
	if (!h) return;
	h.removeAllListeners("request");
	h.on("request", (req, res) => server.handleHttp(req, res));
	h.removeAllListeners("upgrade");
	h.on("upgrade", (req, socket, head) => server.onUpgrade(req, socket, head));
}

async function selfCheck(server, before) {
	const problems = [];
	if (before.listening && !server.http?.listening) problems.push("web server stopped listening");
	for (const { n, sock, open } of before.nets) {
		if (open && (n.conn?.socket !== sock || sock.destroyed)) problems.push(`${n.config.name}: IRC socket was lost`);
	}
	try {
		server.store.db.prepare("SELECT 1").get();
	} catch (e) {
		problems.push("message store: " + e.message);
	}
	// Ask the web server for a page through the real listener.
	const addr = server.http?.address?.();
	if (addr && typeof addr === "object") {
		const ok = await new Promise((resolve) => {
			const mod = server.tls?.enabled ? https : http;
			const host = addr.address === "::" || addr.address === "0.0.0.0" ? "127.0.0.1" : addr.address;
			// Loopback self-test only: the certificate is for the public name, not 127.0.0.1.
			const req = mod.get({ host, port: addr.port, path: "/api/health", rejectUnauthorized: false, timeout: 4000 }, (res) => {
				res.resume();
				resolve(res.statusCode === 200);
			});
			req.on("timeout", () => req.destroy());
			req.on("error", () => resolve(false));
		});
		if (!ok) problems.push("web server did not answer /api/health");
	}
	return problems;
}

/**
 * Adopt a running server (whose code is an older release) onto this release.
 * Returns { applied: true, from, to } or { applied: false, needsRestart: reason } or throws after rolling back.
 */
export async function adopt(server, { dryRun = false } = {}) {
	const from = server.version || server.status?.().version || "unknown";
	const abi = server.hotAbi ?? 0;
	if (!ADOPTS_FROM.includes(abi)) {
		return { applied: false, needsRestart: `this release (${VERSION}) can't take over live state from hot-update ABI ${abi}; a restart is needed` };
	}
	if (dryRun) return { applied: false, dryRun: true, from, to: VERSION };

	const before = liveState(server);
	const groups = collect(server);
	const undo = [];
	try {
		for (const [Cls, objs] of groups) {
			for (const o of objs) {
				undo.push([o, Object.getPrototypeOf(o)]);
				Object.setPrototypeOf(o, Cls.prototype);
			}
		}
		// Per-object fix-ups (new fields etc.), then move sockets, events and timers onto the new code.
		for (const [, objs] of groups) for (const o of objs) o.hotUpgrade?.();
		for (const c of groups.get(IrcConnection)) c.hotAttach?.();
		for (const n of groups.get(Network)) n.hotAttach?.();
		for (const s of [...groups.get(UserSession), ...groups.get(GuestSession)]) s.hotAttach?.();
		wireHttp(server);
		// New WebSocket server object (picks up a fixed `ws` if the release ships one).
		const oldWss = server.wss;
		server.wss = new WebSocketServer({ noServer: true, maxPayload: server.wsMaxPayload || 1_000_000 });
		// The control socket is served by this release's code from now on.
		stopControl(server);
		if (server.config.control !== false) await startControl(server);
		server.hotAttach?.();

		const problems = await selfCheck(server, before);
		if (problems.length) throw new Error(problems.join("; "));

		server.hotAbi = HOT_ABI;
		server.version = VERSION;
		server.codeDir = ROOT;
		server.hotLoads = (server.hotLoads || 0) + 1;
		server.lastHotLoad = { from, to: VERSION, at: Date.now() };
		// Tabs reconnect (code 4002) and reload into the new interface. IRC is unaffected.
		for (const c of oldWss?.clients || []) c.close(4002, "Orivel updated");
		console.log(`[update] hot-updated ${from} → ${VERSION} (${before.nets.filter((x) => x.open).length} open IRC connection(s) kept, ${before.nets.length} network(s) in all)`);
		return { applied: true, from, to: VERSION, kept: before.nets.filter((x) => x.open).length };
	} catch (e) {
		// Roll back: old prototypes, old wiring.
		for (const [o, proto] of undo.reverse()) Object.setPrototypeOf(o, proto);
		try {
			for (const [Cls, objs] of groups) if (Cls === IrcConnection) for (const c of objs) c.hotAttach?.();
			for (const n of groups.get(Network)) n.hotAttach?.();
			wireHttp(server);
			stopControl(server);
			if (server.config.control !== false) await startControl(server).catch(() => {});
		} catch {}
		console.error(`[update] hot update to ${VERSION} failed and was rolled back: ${e.message}`);
		throw new Error(`hot update failed and was rolled back: ${e.message}`);
	}
}

/**
 * Pre-flight run in a separate process before touching the live one: every module loads, the
 * parser/highlighter/storage work. `orivel selftest` calls this.
 */
export async function selftest() {
	const { parse, serialize } = await import("./irc/parser.js");
	const m = parse("@label=a;time=2026-01-01T00:00:00Z :n!u@h PRIVMSG #c :hi there");
	if (m.command !== "PRIVMSG" || m.params[1] !== "hi there" || m.tags.label !== "a") throw new Error("parser");
	if (serialize("PRIVMSG", ["#c", "a\r\nQUIT"]).includes("\n")) throw new Error("serializer lets CR/LF through");
	const { compileHighlighter } = await import("./highlight.js");
	const hl = compileHighlighter({ rules: [{ pattern: "orivel", mode: "word" }], exceptions: [], highlightNick: true });
	if (!hl) throw new Error("highlighter");
	const store = new MessageStore(":memory:");
	store.insert("u", "n", "#c", { id: "x", time: 1, type: "message", nick: "a", text: "hello" });
	if (!store.before("u", "n", "#c", 2, 5).length) throw new Error("storage");
	await import("./commands.js");
	await import("./session.js");
	await import("./preview.js");
	await import("./export.js");
	return { ok: true, version: VERSION, hotAbi: HOT_ABI, adoptsFrom: ADOPTS_FROM, node: process.versions.node };
}
