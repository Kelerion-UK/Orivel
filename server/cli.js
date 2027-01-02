// Orivel CLI: run the server and administer it.
// User commands talk to a running service over its control socket, so changes apply
// immediately; if the service isn't running they edit the data directory directly.
import fs from "node:fs";
import path from "node:path";
import { OrivelServer, loadConfig, homeDir, purgeUserFiles, userNetworkIds } from "./index.js";
import { hashPassword } from "./auth.js";
import { UserSession } from "./session.js";
import { MessageStore } from "./storage.js";
import { request, socketPath, probe } from "./control.js";
import { SERVICE } from "./updater.js";


// Flags that take a value: --name value or --name=value (repeatable ones collect into arrays)
const VALUE_FLAGS = new Set(["--at", "--key", "--restart", "--message", "--older-than", "--user", "--lounge-user", "--recent-days", "--tz", "--map", "--sqlite", "--config", "--uploads", "--skip", "--only", "--out", "--network", "--since", "--until", "--format"]);
const argv = process.argv.slice(2);
const flags = new Set();
const opts = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a.startsWith("--") && a.includes("=")) {
		const [k, ...v] = a.split("=");
		(opts[k] ||= []).push(v.join("="));
	} else if (VALUE_FLAGS.has(a)) (opts[a] ||= []).push(argv[++i]);
	else if (a.startsWith("-")) flags.add(a);
	else positional.push(a);
}
const opt = (k) => opts[k]?.at(-1);

// Refuse unknown options instead of silently ignoring them (an older install would otherwise
// quietly do the wrong thing, e.g. import a channel you asked it to --skip).
const KNOWN_FLAGS = {
	"import-thelounge": ["--dry-run", "-n", "--list", "--include-parted", "--all-queries", "--connect", "--quiet", "--no-logs"],
	export: ["--into-logs", "--verbose", "-v"],
	"export-thelounge": ["--quiet"],
	"close-dms": ["--include-unread", "--include-pinned", "--dry-run", "-n"],
	"merge-logs": ["--dry-run", "-n"],
	passwd: ["--keep-sessions", "--password-stdin"],
	add: ["--password-stdin"],
	useradd: ["--password-stdin"],
	del: ["--purge", "--yes", "-y"],
	remove: ["--purge", "--yes", "-y"],
	userdel: ["--purge", "--yes", "-y"],
	update: ["--inbox", "--check", "--latest", "--timer", "--dry-run"], // --timer: passed by the daily check unit
	security: ["--offline", "--json"],
	selftest: ["--json"],
	restart: ["--now"],
	backup: [],
	guests: ["--count", "--json"],
};
const KNOWN_VALUES = {
	"import-thelounge": ["--user", "--lounge-user", "--recent-days", "--tz", "--map", "--sqlite", "--config", "--skip", "--only"],
	"export-thelounge": ["--lounge-user", "--out", "--tz", "--sqlite", "--config", "--uploads", "--skip", "--only"],
	export: ["--user", "--out", "--network", "--since", "--until", "--format", "--skip", "--only"],
	"close-dms": ["--user", "--network", "--older-than"],
	"merge-logs": ["--user"],
	update: ["--restart"],
	restart: ["--at", "--message"],
	sign: ["--key"],
};
{
	const c = positional[0];
	const okFlags = new Set([...(KNOWN_FLAGS[c] || []), "--help", "-h", "--version"]);
	const okValues = new Set(KNOWN_VALUES[c] || []);
	const bad = [...flags].filter((f) => !okFlags.has(f)).concat(Object.keys(opts).filter((k) => !okValues.has(k)));
	if (bad.length) {
		console.error(`Unknown option${bad.length > 1 ? "s" : ""} for "orivel ${c || ""}": ${bad.join(", ")}`);
		console.error(`Nothing was done. Check "orivel help" — and "orivel version", in case the installed Orivel is older than you expect.`);
		process.exit(2);
	}
}
const [cmd = "help", ...args] = positional;
const command = flags.has("--version") || flags.has("-v") ? "version" : cmd;
const home = homeDir();
const has = (...f) => f.some((x) => flags.has(x));

const validName = (n) => /^[a-zA-Z0-9_.-]{1,64}$/.test(n || "");
const usersDir = () => {
	loadConfig(home);
	return path.join(home, "users");
};

function readHidden(prompt) {
	return new Promise((resolve, reject) => {
		const { stdin, stdout } = process;
		if (!stdin.isTTY) return reject(new Error("No terminal for a password prompt — use --password-stdin or ORIVEL_PASSWORD"));
		stdout.write(prompt);
		stdin.setRawMode(true);
		stdin.resume();
		stdin.setEncoding("utf8");
		let value = "";
		const onData = (ch) => {
			for (const c of ch) {
				if (c === "\r" || c === "\n") {
					stdin.setRawMode(false);
					stdin.pause();
					stdin.off("data", onData);
					stdout.write("\n");
					return resolve(value);
				}
				if (c === "\u0003") {
					stdout.write("\n");
					process.exit(130);
				}
				if (c === "\u007f" || c === "\b") {
					if (value) {
						value = value.slice(0, -1);
						stdout.write("\b \b");
					}
				} else {
					value += c;
					stdout.write("*");
				}
			}
		};
		stdin.on("data", onData);
	});
}

async function getPassword() {
	let pw;
	if (has("--password-stdin")) {
		pw = fs.readFileSync(0, "utf8").replace(/\r?\n$/, "");
	} else if ((process.env.ORIVEL_PASSWORD || process.env.LUMEN_PASSWORD)) {
		pw = (process.env.ORIVEL_PASSWORD || process.env.LUMEN_PASSWORD);
	} else {
		pw = await readHidden("New password: ");
		const again = await readHidden("Repeat password: ");
		if (pw !== again) throw new Error("Passwords do not match");
	}
	if (pw.length < 6) throw new Error("Use at least 6 characters");
	return hashPassword(pw);
}

async function confirm(question) {
	if (has("-y", "--yes")) return true;
	if (!process.stdin.isTTY) throw new Error("Refusing without confirmation — pass --yes");
	const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout });
	const a = await new Promise((r) => rl.question(question + " [y/N] ", r));
	rl.close();
	return /^y(es)?$/i.test(a.trim());
}

const offlineNote = "(service not running — changed the data directory directly)";

/** Rewrite a user file the way the server saves it (a temporary file, then a rename): written in place, an
 *  interrupted write or a full disk truncates it and that account no longer loads. Keeps the owner when
 *  run as root, so the service can still read it. */
function writeUserFile(file, data) {
	const tmp = file + ".tmp";
	fs.writeFileSync(tmp, JSON.stringify(data, null, "\t"), { mode: 0o600 });
	if (process.getuid?.() === 0) {
		const st = fs.statSync(file);
		fs.chownSync(tmp, st.uid, st.gid);
	}
	fs.renameSync(tmp, file);
}

function fmtUptime(s) {
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);
	return `${d ? d + "d " : ""}${h}h ${m}m`;
}

try {
	switch (command) {
		case "start": {
			const config = loadConfig(home);
			if (process.env.PORT) config.port = parseInt(process.env.PORT, 10);
			const server = new OrivelServer(config);
			const addr = await server.listen();
			console.log(`Orivel ${server.publicInfo().version} listening on ${server.tls.enabled ? "https" : "http"}://${addr.address}:${addr.port}  (home: ${home}, pid ${process.pid})`);
			if (!server.sessions.size) console.log("No users yet — create one with:  orivel add <username>");
			let stopping = false;
			const shutdown = async (sig) => {
				if (stopping) return;
				stopping = true;
				console.log(`${sig} received — disconnecting from IRC and shutting down…`);
				const force = setTimeout(() => process.exit(0), 8000);
				force.unref();
				await server.close();
				process.exit(0);
			};
			process.on("SIGINT", () => shutdown("SIGINT"));
			process.on("SIGTERM", () => shutdown("SIGTERM"));
			process.on("SIGHUP", () => {
				console.log("SIGHUP received — reloading configuration and users");
				server.reload();
			});
			break;
		}

		case "status": {
			const r = await request(home, { cmd: "status" });
			if (!r) {
				console.log("Orivel is not running.");
				process.exit(3); // LSB "not running"
			}
			const s = r.status;
			console.log(`Orivel ${s.version} — running (pid ${s.pid}, up ${fmtUptime(s.uptime)}, ${s.memoryMB} MB)`);
			console.log(`Listening on ${s.https?.enabled ? "https" : "http"}://${s.listen?.address}:${s.listen?.port} · data in ${s.home}`);
			if (s.https?.enabled) {
				const c = s.https.cert;
				console.log(`HTTPS (${s.https.mode === "acme" ? "Let's Encrypt" + (s.https.acme?.staging ? " staging" : "") : "certificate files"})${s.https.redirectPort ? ` · HTTP :${s.https.redirectPort} redirects to HTTPS` : ""}`);
				if (c) console.log(`  certificate: ${c.names.join(", ") || c.subject} · issued by ${c.issuer} · expires ${c.validTo.slice(0, 10)} (${c.daysLeft} days)`);
				if (s.https.error) console.log(`  ! ${s.https.error}`);
			}
			if (s.guests) console.log(`Guest chat${s.guests.port ? ` on port ${s.guests.port}` : ""}: ${s.guests.online} online · ${s.guests.memoryMB} MB of guest history in memory`);
			if (s.hotLoads) console.log(`Hot updates since start: ${s.hotLoads}${s.lastHotLoad ? ` (last: ${s.lastHotLoad.from} → ${s.lastHotLoad.to})` : ""}`);
			for (const f of s.security?.findings || []) console.log(`! security: ${f.what}`);
			if (s.history && s.history.mode !== "off") console.log(`History encrypted: ${s.history.mode === "account" ? `a key per account (${s.history.unlocked} of ${s.history.accounts} unlocked now)` : "server key"}${s.history.converting ? " · converting older messages" : ""}`);
			if (s.update?.available) console.log(`! update: Orivel ${s.update.available} is available (${s.update.page}). Install: sudo orivel update --latest`);
			if (s.update?.error) console.log(`! update check failed ${s.update.lastCheck}: ${s.update.error}`);
			for (const u of s.users) {
				console.log(`\n  ${u.name}  (${u.browsers} browser${u.browsers === 1 ? "" : "s"} open)`);
				for (const n of u.networks) console.log(`    ${n.status === "connected" ? "●" : "○"} ${n.name} — ${n.status}${n.nick ? " as " + n.nick : ""}${n.oper ? " [oper]" : ""}`);
				if (!u.networks.length) console.log("    (no networks)");
			}
			if (!s.users.length) console.log("\n  No users. Add one with: orivel add <username>");
			break;
		}

		case "reload": {
			const r = await request(home, { cmd: "reload" });
			if (!r) throw new Error("Orivel is not running");
			const rep = r.report;
			console.log("Reloaded.");
			if (rep.config.length) console.log("  config changed: " + rep.config.join(", "));
			if (rep.added.length) console.log("  users added: " + rep.added.join(", "));
			if (rep.removed.length) console.log("  users removed: " + rep.removed.join(", "));
			if (rep.updated.length) console.log("  passwords updated: " + rep.updated.join(", "));
			if (rep.tls) {
				if (rep.tls.error) console.log("  ! TLS: " + rep.tls.error);
				else if (rep.tls.cert) console.log(`  certificate ${rep.tls.reloaded ? "reloaded" : "unchanged"}: ${rep.tls.cert.names.join(", ")} · expires ${rep.tls.cert.validTo.slice(0, 10)} (${rep.tls.cert.daysLeft} days)`);
			}
			for (const w of rep.warnings) console.log("  ! " + w);
			break;
		}

		case "add":
		case "useradd": {
			const name = args[0];
			if (!validName(name)) throw new Error("Usage: orivel add <username>  (letters, digits, _ . -)");
			const passwordHash = await getPassword();
			const r = await request(home, { cmd: "user-add", name, passwordHash });
			if (!r) UserSession.create(usersDir(), name, passwordHash);
			console.log(`User ${name} created ${r ? "and is live." : offlineNote}`);
			break;
		}

		case "2fa-off": {
			const name = args[0];
			if (!validName(name)) throw new Error("Usage: orivel 2fa-off <username>");
			const file = path.join(usersDir(), name + ".json");
			if (!fs.existsSync(file)) throw new Error(`No such user ${name}`);
			const r = await request(home, { cmd: "user-2fa-off", name });
			if (!r) {
				const data = JSON.parse(fs.readFileSync(file, "utf8"));
				delete data.totp;
				delete data.passkeys;
				writeUserFile(file, data);
			}
			console.log(`Sign-in codes and passkeys removed for ${name} ${r ? "" : offlineNote}`.trim());
			break;
		}

		case "passwd": {
			const name = args[0];
			if (!validName(name)) throw new Error("Usage: orivel passwd <username> [--keep-sessions]");
			const keepSessions = has("--keep-sessions");
			const file = path.join(usersDir(), name + ".json");
			if (!fs.existsSync(file)) throw new Error(`No such user ${name}`);
			const passwordHash = await getPassword();
			const r = await request(home, { cmd: "user-passwd", name, passwordHash, keepSessions });
			if (!r) {
				const data = JSON.parse(fs.readFileSync(file, "utf8"));
				data.password = passwordHash;
				if (!keepSessions) data.tokens = [];
				writeUserFile(file, data);
			}
			console.log(`Password for ${name} changed${keepSessions ? "" : "; all their browser sessions were signed out"} ${r ? "" : offlineNote}`.trim());
			break;
		}

		case "del":
		case "remove":
		case "userdel": {
			const name = args[0];
			if (!validName(name)) throw new Error("Usage: orivel del <username> [--purge] [--yes]");
			const purge = has("--purge");
			const file = path.join(usersDir(), name + ".json");
			if (!fs.existsSync(file)) throw new Error(`No such user ${name}`);
			if (!(await confirm(`Delete user ${name}${purge ? ", their history, text logs and avatars (files they uploaded stay)" : ""}?`))) {
				console.log("Aborted.");
				break;
			}
			const r = await request(home, { cmd: "user-del", name, purge });
			if (!r) {
				const netIds = userNetworkIds(file);
				fs.rmSync(file);
				fs.rmSync(file.replace(/\.json$/, ".history"), { force: true });
				if (purge) {
					const store = new MessageStore(path.join(home, "messages.sqlite"));
					store.recoverHeld(); // or theirs would be back at the next start
					store.deleteUser(name);
					purgeUserFiles(home, loadConfig(home), name, netIds);
				}
			}
			console.log(`User ${name} removed${purge ? " (history, text logs and avatars purged; uploaded files are kept)" : " (history and text logs kept — use --purge to delete them)"} ${r ? "" : offlineNote}`.trim());
			break;
		}

		case "logout": {
			const name = args[0];
			if (!validName(name)) throw new Error("Usage: orivel logout <username>");
			const r = await request(home, { cmd: "user-logout", name });
			if (!r) {
				const file = path.join(usersDir(), name + ".json");
				const data = JSON.parse(fs.readFileSync(file, "utf8"));
				data.tokens = [];
				writeUserFile(file, data);
			}
			console.log(`Signed ${name} out of every browser ${r ? `(${r.revoked} session${r.revoked === 1 ? "" : "s"})` : offlineNote}`);
			break;
		}

		case "export-thelounge": {
			// One zip of a The Lounge user's history and linked uploads, read from The Lounge's own files (it needn't be running)
			const { exportLoungeZip } = await import("./lounge-export.js");
			const logsDir = path.resolve(args[0] || "/etc/thelounge/logs/" + (opt("--lounge-user") || ""));
			const loungeUser = opt("--lounge-user") || path.basename(logsDir);
			if (!args[0] && !opt("--lounge-user")) throw new Error("Usage: orivel export-thelounge <thelounge logs dir, e.g. /etc/thelounge/logs/alice> --out alice.zip [--uploads <thelounge uploads dir>]");
			const out = path.resolve(opt("--out") || `${loungeUser}-thelounge.zip`);
			if (fs.existsSync(out)) throw new Error(`${out} already exists: choose another name with --out`);
			let tzOffsetMin = 0;
			if (opt("--tz")) {
				const m = /^([+-])(\d\d):?(\d\d)$/.exec(opt("--tz"));
				if (!m) throw new Error("--tz must look like +01:00 or -0500 (only used for very old Lounge log timestamps)");
				tzOffsetMin = (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
			}
			const loungeHome = path.dirname(path.dirname(logsDir));
			const uploadsDir = path.resolve(opt("--uploads") || path.join(loungeHome, "uploads"));
			console.log(`Exporting The Lounge user "${loungeUser}" from ${logsDir} to ${out} …`);
			const started = Date.now();
			const r = await exportLoungeZip({
				logsDir,
				sqliteFile: opt("--sqlite") || path.join(path.dirname(logsDir), `${loungeUser}.sqlite3`),
				configFile: opt("--config") || path.join(loungeHome, "users", `${loungeUser}.json`),
				uploadsDir: fs.existsSync(uploadsDir) ? uploadsDir : null,
				tzOffsetMin,
				skip: opts["--skip"],
				only: opts["--only"],
				out,
				who: loungeUser,
				log: has("--quiet") ? undefined : (l) => console.log(l),
			});
			const sudoUid = Number(process.env.SUDO_UID);
			if (!isNaN(sudoUid) && process.getuid?.() === 0) fs.chownSync(out, sudoUid, Number(process.env.SUDO_GID) || sudoUid);
			console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s: ${r.messages.toLocaleString()} messages in ${r.chats} conversations, ${r.files} files.${fs.existsSync(uploadsDir) ? "" : "\n(no uploads folder found: add --uploads <dir> to include the files people shared)"}`);
			break;
		}
		case "import-thelounge": {
			const { importTheLounge, makePrivs } = await import("./importers/thelounge.js");
			const logsDir = path.resolve(args[0] || "/etc/thelounge/logs/" + (opt("--lounge-user") || ""));
			const loungeUser = opt("--lounge-user") || path.basename(logsDir);
			const orivelUser = opt("--user") || loungeUser;
			const listOnly = has("--list");
			const dryRun = has("--dry-run", "-n") || listOnly;
			if (!args[0] && !opt("--lounge-user")) throw new Error("Usage: orivel import-thelounge <thelounge logs dir, e.g. /etc/thelounge/logs/alice> [--user <orivel user>] [--dry-run]");
			if (!dryRun && (await probe(socketPath(home)))) {
				throw new Error(`Orivel is running. Stop it first so the import can safely update your networks:\n  sudo systemctl stop ${SERVICE} && sudo orivel import-thelounge ` + logsDir + ` && sudo systemctl start ${SERVICE}`);
			}
			let tzOffsetMin = 0;
			if (opt("--tz")) {
				const m = /^([+-])(\d\d):?(\d\d)$/.exec(opt("--tz"));
				if (!m) throw new Error("--tz must look like +01:00 or -0500 (only used for very old Lounge log timestamps)");
				tzOffsetMin = (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
			}
			const map = {};
			for (const m of opts["--map"] || []) {
				const i = m.indexOf("=");
				if (i < 1) throw new Error(`--map expects "TheLounge name=Orivel network name", got "${m}"`);
				map[m.slice(0, i)] = m.slice(i + 1);
			}
			const config = loadConfig(home);
			if (!dryRun) {
				try {
					const { execFileSync } = await import("node:child_process");
					const active = execFileSync("systemctl", ["is-active", "thelounge"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
					if (active === "active") console.log("Note: The Lounge is still running. The import will wait whenever it's writing, but for a\n      clean, fast import stop it first:  sudo systemctl stop thelounge\n");
				} catch {}
			}
			const skip = (opts["--skip"] || []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
			const only = (opts["--only"] || []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
			console.log(
				listOnly
					? `Conversations in The Lounge history for “${loungeUser}” (${logsDir}), largest first — nothing is imported:`
					: `Importing The Lounge history for “${loungeUser}” from ${logsDir} into Orivel user “${orivelUser}”${dryRun ? "  (dry run — nothing will be written)" : ""}`,
			);
			if (skip.length) console.log(`Skipping: ${skip.join(", ")}`);
			if (only.length) console.log(`Only: ${only.join(", ")}`);
			const started = Date.now();
			const t = await importTheLounge({
				logsDir,
				loungeUser,
				sqliteFile: opt("--sqlite"),
				configFile: opt("--config"),
				orivelHome: home,
				orivelUser,
				dryRun,
				tzOffsetMin,
				map,
				recentDays: opt("--recent-days") ? parseInt(opt("--recent-days"), 10) : 90,
				includeAllQueries: has("--all-queries"),
				includeParted: has("--include-parted"),
				connect: has("--connect"),
				privs: makePrivs((process.env.ORIVEL_SERVICE_USER || process.env.LUMEN_SERVICE_USER) || null),
				skip,
				only,
				listOnly,
			});
			if (listOnly) {
				console.log(`\nThen import, leaving out the big ones, e.g.:\n  sudo orivel import-thelounge ${logsDir} --skip "#services" --skip "#oper-*"`);
				break;
			}
			console.log(
				`\nDone in ${((Date.now() - started) / 1000).toFixed(1)}s: ${t.networks} network(s)${t.created ? ` (${t.created} created in Orivel)` : ""}, ${t.buffers} conversation(s).` +
					`${t.skippedBuffers ? ` ${t.skippedBuffers} skipped.` : ""}\n  ${t.imported.toLocaleString()} messages imported · ${t.duplicates.toLocaleString()} duplicates merged (text log + SQLite) · ${t.alreadyPresent.toLocaleString()} already in Orivel · ${t.skipped.toLocaleString()} non-chat entries skipped`,
			);
			if (!dryRun && !has("--no-logs") && config.logs?.text !== false && t.orivelNetworkIds?.length) {
				// Put the imported history into Orivel's text logs too (merged with what's there, in time order)
				const { exportLogs } = await import("./export.js");
				const logsRoot = path.resolve(home, config.logs?.dir || "logs");
				console.log(`\nWriting text logs to ${path.join(logsRoot, orivelUser)} …`);
				const started2 = Date.now();
				const e = exportLogs({
					home,
					user: orivelUser,
					out: logsRoot,
					intoLogs: true,
					format: "text",
					networkIds: t.orivelNetworkIds,
					only,
					skip,
					privs: { asReader: (fn) => fn(), start() {} }, // already running as the service user here
				});
				console.log(`  ${e.messages.toLocaleString()} lines in ${e.files} file(s), ${((Date.now() - started2) / 1000).toFixed(1)}s`);
			}
			if (!dryRun) console.log(`\nStart Orivel again to see it:  sudo systemctl start ${SERVICE}`);
			break;
		}

		case "export": {
			const { exportLogs } = await import("./export.js");
			const { makePrivs } = await import("./importers/thelounge.js");
			const config = loadConfig(home);
			const users = fs.readdirSync(path.join(home, "users")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
			const intoLogs = has("--into-logs");
			// The user can be given as --user or plainly; rebuilding logs defaults to everyone.
			const named = [...(opts["--user"] || []), ...args].filter(Boolean);
			for (const u of named) if (!users.includes(u)) throw new Error(`No such Orivel user "${u}" (${users.join(", ")})`);
			const targets = named.length ? named : intoLogs || users.length === 1 ? users : [];
			if (!targets.length) throw new Error(`Which user? orivel export <user> (${users.join(", ") || "no users"})`);
			const user = targets[0];
			const format = opt("--format") || "text";
			if (!["text", "jsonl"].includes(format)) throw new Error("--format must be text or jsonl");
			if (intoLogs && format !== "text") throw new Error("--into-logs always writes text logs");
			const jobOpts = {
				networks: opts["--network"],
				only: (opts["--only"] || []).flatMap((x) => x.split(",")),
				skip: (opts["--skip"] || []).flatMap((x) => x.split(",")),
				since: opt("--since"),
				until: opt("--until"),
				verbose: has("--verbose", "-v"),
			};
			if (intoLogs && (await probe(socketPath(home)))) {
				// Running: let the service do it, holding live log writes meanwhile. Nobody is disconnected.
				console.log(`Rebuilding text logs for ${targets.join(", ")} from the database (Orivel keeps running)…`);
				const started = Date.now();
				const r = await request(home, { cmd: "export-logs", users: targets, opts: jobOpts }, 3_600_000);
				for (const l of r.lines || []) console.log(l);
				for (const t of r.result) console.log(`${t.user}: ${t.messages.toLocaleString()} lines in ${t.files} file(s)`);
				console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
				break;
			}
			if (targets.length > 1) throw new Error("Orivel isn't running: give one user at a time (orivel export <user> --into-logs)");
			const logsRoot = path.resolve(home, config.logs?.dir || "logs");
			const out = intoLogs ? logsRoot : path.resolve(opt("--out") || "orivel-export");
			// Write as root (then hand files to whoever ran sudo) unless rebuilding Orivel's own logs.
			const svc = (process.env.ORIVEL_SERVICE_USER || process.env.LUMEN_SERVICE_USER) || null;
			const base = makePrivs(svc);
			const sudoUid = parseInt(process.env.SUDO_UID || "", 10);
			const sudoGid = parseInt(process.env.SUDO_GID || "", 10);
			const privs = intoLogs || !base.active
				? { asReader: (fn) => fn(), start() {} }
				: {
						asReader: base.asReader,
						start: base.start,
						chownOut: (p) => {
							if (sudoUid >= 0 && !isNaN(sudoUid)) base.asReader(() => fs.chownSync(p, sudoUid, isNaN(sudoGid) ? sudoUid : sudoGid));
						},
					};
			if (base.active) base.start(); // read Orivel's database as the service user
			console.log(intoLogs ? `Rebuilding Orivel's text logs for “${user}” in ${path.join(logsRoot, user)} from the database (includes imported history)…` : `Exporting “${user}” to ${out} (${format})…`);
			const started = Date.now();
			const t = exportLogs({
				home,
				user,
				out,
				intoLogs,
				format,
				...jobOpts,
				privs,
			});
			if (!intoLogs && privs.chownOut && fs.existsSync(out)) privs.chownOut(out);
			console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s: ${t.messages.toLocaleString()} lines in ${t.files} file(s).`);
			if (intoLogs) console.log(`Start Orivel again:  sudo systemctl start ${SERVICE}   (it appends new messages to these same files)`);
			break;
		}

		case "merge-logs": {
			// Fold an old text-log folder into another, e.g. irc.example.net → Example-Net
			const [from, into] = args;
			if (!from || !into) throw new Error("Usage: orivel merge-logs <old folder> <into folder>   (folders under the user's logs directory)");
			const { mergeLogFolders } = await import("./export.js");
			const { makePrivs } = await import("./importers/thelounge.js");
			const config = loadConfig(home);
			const users = fs.readdirSync(path.join(home, "users")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
			const user = opt("--user") || (users.length === 1 ? users[0] : null);
			if (!user) throw new Error(`Which user? Use --user (${users.join(", ") || "no users"})`);
			const dryRun = has("--dry-run", "-n");
			if (!dryRun && (await probe(socketPath(home)))) {
				const r = await request(home, { cmd: "merge-logs", opts: { user, from, into } }, 3_600_000);
				for (const l of r.lines || []) console.log(l);
				console.log("Done (Orivel kept running).");
				break;
			}
			makePrivs((process.env.ORIVEL_SERVICE_USER || process.env.LUMEN_SERVICE_USER) || null).start(); // files stay owned by the Orivel service user
			const root = path.resolve(home, config.logs?.dir || "logs");
			console.log(`${dryRun ? "Would merge" : "Merging"} ${path.join(root, user, from)} → ${path.join(root, user, into)}`);
			const r = mergeLogFolders({ root, user, from, into, dryRun });
			console.log(`\n${r.merged} conversation(s) merged${dryRun ? "" : ` (${r.lines.toLocaleString()} lines)`}, ${r.moved} moved.${r.left.length ? ` Left alone: ${r.left.join(", ")}` : ""}`);
			if (!dryRun) console.log(`Start Orivel again:  sudo systemctl start ${SERVICE}`);
			break;
		}

		case "close-dms": {
			const users = fs.readdirSync(usersDir()).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
			const name = opt("--user") || args[0] || (users.length === 1 ? users[0] : null);
			if (!name) throw new Error(`Which user? orivel close-dms <user>  (${users.join(", ")})`);
			const olderThanDays = opt("--older-than") ? parseInt(String(opt("--older-than")).replace(/d$/, ""), 10) : 0;
			if (opt("--older-than") && !(olderThanDays > 0)) throw new Error("--older-than takes a number of days, e.g. --older-than 30");
			const req = { cmd: "close-dms", name, network: opt("--network"), olderThanDays, includeUnread: has("--include-unread"), includePinned: has("--include-pinned"), dryRun: has("--dry-run", "-n") };
			const r = await request(home, req);
			let count;
			if (r) count = r.count;
			else {
				// Offline: edit the user file directly (no unread/activity info, so only pinned is respected).
				const { MessageStore } = await import("./storage.js");
				const file = path.join(usersDir(), name + ".json");
				const data = JSON.parse(fs.readFileSync(file, "utf8"));
				const store = olderThanDays ? new MessageStore(path.join(home, "messages.sqlite")) : null;
				const { makeCasefold } = await import("./irc/parser.js");
				const { globToRegExp } = await import("./util.js");
				count = 0;
				for (const n of data.networks || []) {
					if (req.network && !globToRegExp(req.network).test(n.name || "")) continue;
					// Window keys use the network's own CASEMAPPING (remembered in its config), as the server does offline
					const f = makeCasefold(n.casemapping || "rfc1459");
					const keep = [];
					for (const q of n.queries || []) {
						const st = (n.buffers || {})[f(q)] || {};
						let close = !(st.pinned && !req.includePinned);
						if (close && store) close = (store.latestTime(name, n.id, f(q)) || 0) < Date.now() - olderThanDays * 86400_000;
						if (close) count++;
						else keep.push(q);
					}
					if (!req.dryRun) n.queries = keep;
				}
				if (!req.dryRun) writeUserFile(file, data);
			}
			console.log(`${req.dryRun ? "Would close" : "Closed"} ${count} direct message${count === 1 ? "" : "s"}${r ? "" : " " + offlineNote}. History is kept — reopen any DM to see it.`);
			break;
		}

		case "net": {
			// orivel net <user>: what each of their IRC connections negotiated (support/debugging)
			if (!args[0]) throw new Error("Usage: orivel net <user>");
			const r = await request(home, { cmd: "net-info", name: args[0] });
			if (!r) throw new Error("Orivel isn't running");
			for (const n of r.networks) {
				console.log(`${n.name} (${n.host}) — ${n.registered ? "connected as " + n.nick : "not connected"}`);
				console.log(`  metadata: ${n.metadataCap || "none"} · enabled [${n.metadataCapsEnabled.join(", ")}] · offered [${n.metadataCapsOffered.join(", ")}] · subscribed ${n.subscribed ? "yes" : "no"}`);
				if (n.notify?.length) console.log(`  notify list (MONITOR${n.monitorLimit ? "=" + n.monitorLimit : " not supported"}): ${n.notify.map((x) => `${x.nick} ${x.online === true ? "online" : x.online === false ? "offline" : "unknown"}`).join(", ")}`);
				const dmAv = (n.dms || []).filter((d) => d.avatar);
				if (n.dms?.length) console.log(`  DMs ${n.dms.length}, showing an avatar ${dmAv.length}${dmAv.length ? " (" + dmAv.map((d) => `${d.nick}: ${d.avatar}${d.known ? "" : " (not known yet; sent on next page load)"}`).join(", ") + ")" : ""}`);
				console.log(`  users known ${n.knownUsers}, with an avatar ${n.usersWithAvatar}${n.avatarNicks?.length ? " (" + n.avatarNicks.join(", ") + ")" : ""}${n.pendingCapRequests.length ? ` · unanswered CAP requests: ${n.pendingCapRequests.join(", ")}` : ""}`);
			}
			break;
		}

		case "list":
		case "users": {
			const r = await request(home, { cmd: "user-list" });
			const list = r
				? r.users
				: fs.readdirSync(usersDir()).filter((f) => f.endsWith(".json")).map((f) => ({ name: f.slice(0, -5) }));
			if (!list.length) console.log("No users.");
			for (const u of list) console.log(r ? `${u.name.padEnd(24)} ${u.networks ?? "-"} network(s) · ${u.sessions ?? 0} signed-in browser(s) · ${u.browsers} open now` : u.name);
			break;
		}

		case "guests": {
			const r = await request(home, { cmd: "guest-list" });
			if (!r) {
				console.log("Orivel is not running.");
				process.exit(3);
			}
			const list = r.guests || [];
			if (flags.has("--json")) {
				console.log(JSON.stringify(list, null, 2));
				break;
			}
			console.log(`${list.length} guest${list.length === 1 ? "" : "s"} online`);
			if (flags.has("--count") || !list.length) break;
			const w = Math.max(4, ...list.map((g) => g.nick.length)) + 2;
			const iw = Math.max(7, ...list.map((g) => g.ip.length)) + 2;
			console.log(`\n  ${"Nick".padEnd(w)}${"Address".padEnd(iw)}${"On for".padEnd(10)}Channels`);
			for (const g of list) {
				const tags = [g.account && g.account.toLowerCase() !== g.nick.toLowerCase() ? `logged in as ${g.account}` : g.account ? "logged in" : "", g.connected ? "" : "not connected", g.browsers ? "" : "tab closed"].filter(Boolean);
				console.log(`  ${g.nick.padEnd(w)}${g.ip.padEnd(iw)}${fmtUptime((Date.now() - g.since) / 1000).padEnd(10)}${g.channels.join(" ") || "-"}${tags.length ? "  (" + tags.join(", ") + ")" : ""}`);
			}
			break;
		}

		case "backup": {
			// Consistent snapshot while running: SQLite's online backup, plus config, users and certs.
			const { spawnSync } = await import("node:child_process");
			const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
			const outDir = path.resolve(args[0] || path.join(home, "backups"));
			fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
			// A backup that was killed (systemd's time limit, a reboot) leaves its work folder behind.
			for (const n of fs.readdirSync(outDir)) {
				const p = path.join(outDir, n);
				if (n.startsWith(".backup-") && Date.now() - fs.statSync(p).mtimeMs > 12 * 3600e3) fs.rmSync(p, { recursive: true, force: true });
			}
			const work = fs.mkdtempSync(path.join(outDir, ".backup-"));
			try {
				const dbFile = path.join(home, "messages.sqlite");
				if (fs.existsSync(dbFile)) await (await import("./util.js")).snapshotDb(dbFile, path.join(work, "messages.sqlite"));
				for (const f of ["config.json", "users", "tls", "themes"]) {
					const p = path.join(home, f);
					if (fs.existsSync(p)) fs.cpSync(p, path.join(work, f), { recursive: true });
				}
				for (const f of (fs.existsSync(path.join(work, "users")) ? fs.readdirSync(path.join(work, "users")) : []).filter((n) => n.endsWith(".history"))) fs.rmSync(path.join(work, "users", f)); // typing history isn't worth keeping
				const out = path.join(outDir, `orivel-backup-${stamp}.tar.gz`);
				const r = spawnSync("tar", ["-czf", out, "-C", work, "."], { stdio: "inherit" });
				if (r.status !== 0) throw new Error("tar failed");
				fs.chmodSync(out, 0o600);
				console.log(`Backup written: ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
				console.log(`Restore: stop Orivel, extract it into ${home} (tar -xzf … -C ${home}), chown -R to the service user, start Orivel.`);
				// Keep the last 7 automatic backups in the default folder.
				if (!args[0]) {
					const { oldBackups } = await import("./util.js");
					for (const n of oldBackups(fs.readdirSync(outDir))) fs.rmSync(path.join(outDir, n));
				}
			} finally {
				fs.rmSync(work, { recursive: true, force: true });
			}
			break;
		}

		case "selftest": {
			// Run by "orivel update" in a separate process before a release is activated.
			const { selftest } = await import("./hot.js");
			try {
				const r = await selftest();
				console.log(has("--json") ? JSON.stringify(r) : `OK — Orivel ${r.version}, hot-update ABI ${r.hotAbi}, Node ${r.node}`);
			} catch (e) {
				console.log(has("--json") ? JSON.stringify({ ok: false, error: e.message }) : "FAILED: " + e.message);
				process.exit(1);
			}
			break;
		}

		case "security": {
			const { securityReport, formatReport } = await import("./security.js");
			const r = await securityReport({ online: !has("--offline") });
			console.log(has("--json") ? JSON.stringify(r, null, 2) : formatReport(r));
			const live = await request(home, { cmd: "status" }).catch(() => null);
			if (live?.status?.version && live.status.node && live.status.node !== process.versions.node)
				console.log(`\nNote: the running service uses Node.js ${live.status.node} (this command ran with ${process.versions.node}).`);
			process.exitCode = r.ok ? 0 : 1;
			break;
		}

		case "update": {
			const up = await import("./updater.js");
			const serviceUser = (process.env.ORIVEL_SERVICE_USER || process.env.LUMEN_SERVICE_USER);
			if (process.getuid?.() !== 0 && !(process.env.ORIVEL_PREFIX_WRITABLE || process.env.LUMEN_PREFIX_WRITABLE)) throw new Error("run as root: sudo orivel update …");
			if (has("--inbox")) {
				const results = await up.processInbox({ home, serviceUser });
				if (!results.length) console.log("Inbox is empty.");
				for (const r of results) console.log(r.error ? `✗ ${r.file}: ${r.error}` : `✓ ${r.file} (${r.version}): ${r.note}`);
				process.exitCode = results.some((r) => r.error) ? 1 : 0;
				break;
			}
			if (has("--check")) {
				// a signed feed of your own (feedUrl) if there is one, otherwise the GitHub releases
				const policy = up.loadPolicy();
				const r = policy.feedUrl ? await up.checkFeed({ home, serviceUser, policy }) : await up.checkGithub({ home, serviceUser, policy, timer: has("--timer") });
				if (r.note) console.log(r.note);
				break;
			}
			const hotCheck = (dir) => request(home, { cmd: "hotload", dir, dryRun: true }, 30_000).catch((e) => ({ error: e.message }));
			const report = ({ version, result: r }) => {
				console.log(`Checked ${version}; nothing was installed.`);
				console.log(r?.error ? "Would need a restart: " + r.error : r?.needsRestart ? "Would need a restart: " + r.needsRestart : r ? "Can be hot-applied." : "Orivel isn't running.");
			};
			if (has("--latest")) {
				const r = await up.installLatest({ home, serviceUser, check: has("--dry-run") ? hotCheck : undefined });
				if (r.note) console.log(r.note);
				else report(r);
				break;
			}
			const src = args[0];
			if (!src) throw new Error("usage: sudo orivel update <release.zip | folder>   (or --inbox / --check)");
			if (has("--dry-run")) {
				report(await up.tryRelease(src, hotCheck, { serviceUser }));
				break;
			}
			const staged = up.stage(src, { serviceUser });
			console.log(`Staged ${staged.version} in ${staged.dir}`);
			const r = await up.activate(staged.dir, { home, restart: opt("--restart") });
			console.log(r.note);
			break;
		}

		case "auto-update":
		case "update-check": {
			const up = await import("./updater.js");
			const what = (args[0] || "").toLowerCase();
			const key = command === "auto-update" ? "autoUpdate" : "updateCheck";
			if (!["on", "off", "status", ""].includes(what)) throw new Error(`usage: sudo orivel ${command} on [every] | off   (every: e.g. 30m, 6h, 1d)`);
			let policy = up.loadPolicy();
			if (what === "on" || what === "off") {
				if (process.getuid?.() !== 0 && !(process.env.ORIVEL_PREFIX_WRITABLE || process.env.LUMEN_PREFIX_WRITABLE)) throw new Error(`run as root: sudo orivel ${command} ${args.join(" ")}`);
				const changes = { [key]: what === "on" };
				if (args[1]) changes.checkEvery = args[1];
				policy = up.setUpdatePolicy(changes);
				up.applyCheckTimer(policy);
			}
			const asked = up.parseEvery(policy.checkEvery);
			const minMs = up.minEvery(policy);
			const every = !asked ? "24h" : asked < minMs ? `${minMs / 60_000}m (${policy.checkEvery} asked; GitHub is checked at most every ${up.MIN_EVERY_GITHUB / 60_000} minutes, your own feedUrl every minute)` : policy.checkEvery;
			console.log(`Update check: ${policy.updateCheck || policy.autoUpdate ? "on" : "off"} · automatic updates: ${policy.autoUpdate ? "on (signed releases only)" : "off"} · every ${every} · from github.com/${policy.releaseRepo}`);
			const st = up.readUpdateStatus();
			if (st?.lastCheck) console.log(`Last check ${st.lastCheck}: ${st.error ? "failed: " + st.error : st.latest && up.compareVersions(st.latest, st.running) > 0 ? `${st.latest} available (running ${st.running})` : `up to date (${st.running})`}`);
			break;
		}

		case "history": {
			if (args[0] !== "compact") throw new Error("usage: sudo orivel history compact");
			// Rewrites the whole database: only with the server stopped
			if (await request(home, { cmd: "status" }, 3000).catch(() => null)) throw new Error("Orivel is running. Stop it first (sudo systemctl stop orivel), compact, then start it again.");
			const file = path.join(home, "messages.sqlite");
			const before = fs.statSync(file).size;
			console.log(`Compacting ${file} (${(before / 1048576).toFixed(0)} MB; needs that much free disk, and takes a while for a large history)…`);
			const { MessageStore } = await import("./storage.js");
			const store = new MessageStore(file);
			store.recoverHeld();
			store.compact();
			store.db.close();
			console.log(`Done: ${(fs.statSync(file).size / 1048576).toFixed(0)} MB`);
			break;
		}

		case "rollback": {
			const up = await import("./updater.js");
			const r = await up.rollback({ home });
			console.log(`Rolled back to ${r.to}: ${r.note}`);
			break;
		}

		case "restart": {
			const up = await import("./updater.js");
			const policy = up.loadPolicy();
			if (opt("--at")) {
				if (!/^\d{1,2}:\d{2}$/.test(opt("--at"))) throw new Error("--at takes a local time like 04:00");
				const t = up.scheduleRestart(opt("--at"));
				console.log(`Graceful restart scheduled for ${t.toLocaleString()} (cancel: sudo systemctl stop orivel-scheduled-restart.timer)`);
				break;
			}
			await up.gracefulRestart(home, opt("--message") || policy.quitMessage);
			console.log("Restarted. IRC connections are coming back now; anything missed is fetched from the server's history.");
			break;
		}

		case "release-key": {
			const up = await import("./updater.js");
			const file = args[0] || "orivel-release.key";
			const pub = up.generateKey(file);
			console.log(`Private key written to ${path.resolve(file)} (keep it off the server).\nAdd this public key to ${up.POLICY_FILE} on the server:\n\n  { "publicKeys": ["${pub}"] }\n`);
			break;
		}

		case "sign": {
			const up = await import("./updater.js");
			if (!args[0] || !opt("--key")) throw new Error("usage: orivel sign <release.zip> --key orivel-release.key");
			console.log("Wrote " + up.signFile(args[0], opt("--key")));
			break;
		}

		case "version":
		case "--version":
		case "-v":
			console.log(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
			break;

		case "help":
		case "--help":
		case "-h":
			printHelp();
			break;

		default:
			console.error(`Unknown command: ${cmd}\n`);
			console.error(`If this command is in the README, your installed Orivel may be older than your copy of the source.\nRun "orivel version" to check, and re-run "sudo ./deploy/install.sh" from the new source to upgrade.\n`);
			printHelp();
			process.exit(2);
	}
} catch (e) {
	console.error("Error:", e.message);
	process.exit(1);
}

function printHelp() {
			console.log(`Orivel ${JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version} — a modern IRCv3 web client

Service:
  orivel start                      Run the server in the foreground (systemd runs this)
  orivel status                     Show whether it's running, users and networks
  orivel reload                     Re-read config.json, users and TLS certificates without
                                     disconnecting anyone (same as SIGHUP / systemctl reload)

Updates (no IRC disconnects when the update can be hot-applied):
  sudo orivel update <release.zip>  Verify, install and activate a release in place
      --dry-run                      Only check: verify it and report whether it can be hot-applied; installs nothing
      --restart now|HH:MM|never      If it can't be hot-applied (e.g. new Node.js ABI)
  sudo orivel update --inbox        Install zips dropped in /opt/orivel/inbox (runs automatically)
  sudo orivel update --check        Check for a new release now (GitHub, or your own signed feedUrl)
  sudo orivel update --latest       Install the newest (signed) GitHub release now (--dry-run: only check it)
  sudo orivel history compact       With Orivel stopped: remove leftover unencrypted copies (history.encrypt)
  sudo orivel update-check on|off   Look for new releases and say so (journal, status, admins' web app)
  sudo orivel auto-update on [every] | off
                                    Also install them by themselves (signed releases only); every: 30m, 6h, 1d…
  sudo orivel rollback              Go back to the previous release (hot when possible)
  sudo orivel restart [--at 04:00]  Graceful restart: clean QUIT, reconnect within seconds,
                                     missed messages fetched from chathistory
  orivel backup [dir]               Snapshot history, config, users and certificates (safe while running;
                                     default: <data dir>/backups, keeps the last 7)
  orivel security [--offline]       Check Node.js, OpenSSL, SQLite and packages for known CVEs
  orivel release-key [file]         Make a signing key pair · orivel sign <zip> --key <file>

Users (applied live when the service is running):
  orivel add <user>                 Create a user
  orivel 2fa-off <user>             Remove someone's sign-in codes and passkeys (locked out)
  orivel passwd <user>              Change a password (signs them out everywhere;
                                     --keep-sessions to keep them signed in)
  orivel del <user> [--purge]       Delete a user (--purge also deletes their logs; --yes to skip the prompt)
  orivel logout <user>              Sign a user out of every browser
  orivel list                       List users
  orivel guests [--count]           Guests online now: nick, address, how long, channels
  orivel net <user>                 Show what a user's IRC connections negotiated (metadata, caps)

  Passwords are prompted for; for scripts use --password-stdin or ORIVEL_PASSWORD.

Migration:
  orivel import-thelounge <dir>     Import The Lounge history, e.g. /etc/thelounge/logs/alice
  orivel export-thelounge <dir>     Write one zip of a The Lounge user's history and shared files (The Lounge needn't run):
      --out <file.zip>               Where to write (default <user>-thelounge.zip), owned by you
      --uploads <dir>                The Lounge's uploads folder (default: next to its logs)
                                     (text logs + alice.sqlite3 merged and de-duplicated;
                                     networks matched or created from users/alice.json)
      --user <name>                  Orivel user to import into (default: same name)
      --list                         Quickly list every conversation and its size (imports nothing)
      --skip <pattern>               Leave out matching conversations (repeatable, wildcards ok):
                                       --skip "#services" --skip "#oper-*" --skip "Libera/#big"
      --only <pattern>               Import only matching conversations (repeatable)
      --dry-run                      Show what would be imported
      --map "Lounge name=Orivel name" Force a network mapping (repeatable)
      --include-parted               Also list channels you've left (shown greyed, not rejoined)
      --all-queries                  Open every DM, not just ones active in the last --recent-days (90)
      --no-logs                      Don't also write the history to Orivel's text logs
      --connect                      Let newly created networks connect automatically
      --tz +01:00                    Timezone of very old (Lounge 2.x) log timestamps

Conversations:
  orivel close-dms [user]           Close direct messages in bulk (history is kept)
      --older-than <days>            Only DMs with no messages for that many days
      --network <pattern>            Only on matching networks
      --include-unread / --include-pinned   Also close those (kept by default)
      --dry-run                      Just count

Text logs:
  Orivel also writes plain-text logs as messages arrive (config.json "logs": { "text": true }):
    <data dir>/logs/<user>/<network>/<#channel or nick>.log   and  (server).log
  One fixed folder per network (renaming the network doesn't change it).

  orivel merge-logs <old> <into>    Merge one text-log folder into another, e.g.
                                       orivel merge-logs irc.example.net Example-Net
                                     (same conversation in both → combined in time order, each line once)
  orivel export                     Write logs from the database (incl. imported history)
      --out <dir>                    Where to write (default ./orivel-export), owned by you
      --into-logs                    Rebuild Orivel's own text logs from the database instead
                                       (stop Orivel first)
      --user <name>                  Which Orivel user (default: the only one)
      --network <pattern>            Only these networks      --only/--skip <pattern>  conversations
      --since 2024-01-01 --until 2024-12-31                    --format text|jsonl

Data directory: ${home}  (set ORIVEL_HOME to change) · control socket: ${socketPath(home)}

With the systemd service installed:  sudo systemctl start|stop|restart|reload|status ${SERVICE}
Version: orivel version`);
}
