// Local admin control socket (unix domain socket in ORIVEL_HOME, mode 0600).
// The `orivel` CLI talks to a running service through it so that user changes
// and reloads apply immediately, without restarting or dropping IRC connections.
// Protocol: one JSON request per line → one JSON response per line.
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { globToRegExp } from "./util.js";

const globMatch = (pattern, value) => globToRegExp(pattern).test(value || "");

export function socketPath(home) {
	const env = process.env.ORIVEL_SOCKET || process.env.LUMEN_SOCKET;
	if (env) return env;
	// A server running since before the rename keeps its socket under the old name (hot updates don't
	// reopen it), so use that one while it's there and the new one isn't.
	const fresh = path.join(home, "orivel.sock");
	const old = path.join(home, "lumen.sock");
	return !fs.existsSync(fresh) && fs.existsSync(old) ? old : fresh;
}

/** Is something already listening on the control socket? */
export function probe(file, timeout = 1000) {
	return new Promise((resolve) => {
		const s = net.connect(file);
		const done = (v) => {
			s.destroy();
			resolve(v);
		};
		s.once("connect", () => done(true));
		s.once("error", () => done(false));
		setTimeout(() => done(false), timeout);
	});
}

export async function startControl(server) {
	const file = socketPath(server.home);
	if (fs.existsSync(file)) {
		if (await probe(file)) throw new Error(`Orivel is already running (control socket ${file} is live)`);
		fs.unlinkSync(file); // stale socket from a crash
	}
	const srv = net.createServer((sock) => {
		let buf = "";
		sock.on("data", async (d) => {
			buf += d;
			let i;
			while ((i = buf.indexOf("\n")) !== -1) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				let req;
				try {
					req = JSON.parse(line);
				} catch {
					sock.write(JSON.stringify({ ok: false, error: "bad request" }) + "\n");
					continue;
				}
				let res;
				try {
					res = { ok: true, ...(await handle(server, req)) };
				} catch (e) {
					res = { ok: false, error: e.message };
				}
				sock.write(JSON.stringify(res) + "\n");
			}
		});
		sock.on("error", () => {});
	});
	const oldMask = process.umask(0o177); // socket created as 0600
	await new Promise((resolve, reject) => {
		srv.once("error", reject);
		srv.listen(file, resolve);
	});
	process.umask(oldMask);
	server.controlServer = srv;
	server.controlFile = file;
	return file;
}

export function stopControl(server) {
	server.controlServer?.close();
	if (server.controlFile) fs.rmSync(server.controlFile, { force: true });
}

async function handle(server, req) {
	switch (req.cmd) {
		case "ping":
			return { pong: true };
		case "status":
			return { status: server.status() };
		case "reload":
			return { report: server.reload() };
		case "user-list":
			return { users: server.listUsers() };
		case "guest-list":
			return { guests: server.listGuests() };
		case "user-add":
			server.addUser(req.name, req.passwordHash);
			return {};
		case "user-del":
			server.removeUser(req.name, { purge: !!req.purge });
			return {};
		case "user-2fa-off":
			server.resetSecondFactor(req.name);
			return {};
		case "user-passwd":
			server.setPassword(req.name, req.passwordHash, { keepSessions: !!req.keepSessions });
			return {};
		case "close-dms": {
			const s = server.sessions.get(req.name);
			if (!s) throw new Error(`No such user ${req.name}`);
			let count = 0;
			for (const n of s.networks.values()) {
				if (req.network && !globMatch(req.network, n.config.name)) continue;
				count += n.closeQueries({ olderThanDays: req.olderThanDays || 0, keepPinned: !req.includePinned, keepUnread: !req.includeUnread, dryRun: !!req.dryRun }).count;
			}
			return { count };
		}
		case "hotload": {
			// Load another release's code into this process (see server/hot.js). Only root/the
			// service user can reach this socket.
			const dir = path.resolve(String(req.dir || ""));
			const entry = path.join(dir, "server", "hot.js");
			if (!fs.existsSync(entry)) throw new Error(`${dir} is not a hot-updatable Orivel release`);
			const mod = await import(pathToFileURL(entry).href);
			return await mod.adopt(server, { dryRun: !!req.dryRun });
		}
		case "export-logs": {
			const logsRoot = path.resolve(server.home, server.config.logs?.dir || "logs");
			const r = await server.runLogJob("export", { home: server.home, out: logsRoot, intoLogs: true, format: "text", ...req.opts }, req.users);
			return { result: r.result, lines: r.lines };
		}
		case "merge-logs": {
			const root = path.resolve(server.home, server.config.logs?.dir || "logs");
			const r = await server.runLogJob("merge", { root, ...req.opts });
			return { result: r.result, lines: r.lines };
		}
		case "security":
			return { report: await server.runSecurityCheck({ online: req.online !== false }) };
		case "prepare-restart":
			server.shutdownMessage = String(req.message || "").slice(0, 300) || null;
			return {};
		case "user-logout":
			return { revoked: server.revokeSessions(req.name) };
		case "net-info": {
			// For support: what one user's IRC connections negotiated, without opening their browser.
			const s = server.sessions.get(req.name);
			if (!s) throw new Error(`No such user ${req.name}`);
			return {
				networks: [...s.networks.values()].map((n) => {
					const c = n.conn;
					const users = [...(n.users?.values?.() || [])];
					return {
						name: n.config.name,
						host: n.config.host,
						nick: n.nick,
						registered: !!c?.registered,
						metadataCap: c?.metadataCap || null,
						metadataCapsEnabled: c ? [...c.caps.enabled].filter((x) => x.includes("metadata")) : [],
						metadataCapsOffered: c ? [...c.caps.available.keys()].filter((x) => x.includes("metadata")) : [],
						pendingCapRequests: c ? [...c.caps.requested] : [],
						subscribed: !!c?.metadata?.subOk,
						knownUsers: users.length,
						// Notify list as Orivel sees it (MONITOR's last word per person), to compare with the IRC server
						monitorLimit: c?.isupport?.get?.("MONITOR") ?? null,
						notify: (n.config.notify || []).map((nick) => ({ nick, online: n.getUser(nick)?.online ?? null })),
						usersWithAvatar: users.filter((u) => u.meta?.avatar).length,
						avatarNicks: users.filter((u) => u.meta?.avatar).map((u) => u.nick).slice(0, 50),
						// What their DM windows actually show (IRC metadata, another Orivel user's, or IRCCloud's)
						dms: [...n.buffers.values()].filter((b) => b.type === "query").slice(0, 50).map((b) => {
							const u = n.getUser(b.name);
							const v = n.userView(u || { nick: b.name, meta: {} });
							return { nick: b.name, known: !!u, avatar: v.avatar ? (v.avatarSource || "set") : null };
						}),
					};
				}),
			};
		}
		default:
			throw new Error("unknown command " + req.cmd);
	}
}

/** Client side: send one request to a running server. Returns null if none is running. */
export function request(home, req, timeout = 15000) {
	const file = socketPath(home);
	return new Promise((resolve, reject) => {
		if (!fs.existsSync(file)) return resolve(null);
		const s = net.connect(file);
		let buf = "";
		const timer = setTimeout(() => {
			s.destroy();
			reject(new Error("Timed out talking to the Orivel service"));
		}, timeout);
		s.on("connect", () => s.write(JSON.stringify(req) + "\n"));
		s.on("data", (d) => {
			buf += d;
			const i = buf.indexOf("\n");
			if (i !== -1) {
				clearTimeout(timer);
				s.end();
				const res = JSON.parse(buf.slice(0, i));
				if (!res.ok) reject(new Error(res.error));
				else resolve(res);
			}
		});
		s.on("error", (e) => {
			clearTimeout(timer);
			if (e.code === "ECONNREFUSED" || e.code === "ENOENT") resolve(null);
			else if (e.code === "EACCES") reject(new Error(`Permission denied on ${file} — run as the Orivel service user (e.g. sudo -u orivel …)`));
			else reject(e);
		});
	});
}
