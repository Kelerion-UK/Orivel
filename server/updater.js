// Installing new releases: `orivel update`, the update inbox, the optional signed release feed,
// `orivel rollback`, release signing keys. Runs as root from the CLI (the service itself never
// writes code: /opt/orivel stays root-owned and read-only to it).
//
// Layout (deploy/install.sh sets it up):
//   /opt/orivel/bin/orivel.js          launcher; runs whatever "current" points at
//   /opt/orivel/releases/<version>/   one folder per release (code, node_modules, built client)
//   /opt/orivel/current -> releases/<version>
//   /opt/orivel/inbox/                drop a release zip here and it's installed (orivel-update.path)
//   /etc/orivel/update.json           trust + policy; root-owned, so the service can't change it
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { request } from "./control.js";

// Installs from before the rename keep /opt/lumen, /etc/lumen and lumen.service: use the new name unless
// only the old one exists.
const either = (fresh, old) => (!fs.existsSync(fresh) && fs.existsSync(old) ? old : fresh);
export const PREFIX = (process.env.ORIVEL_PREFIX || process.env.LUMEN_PREFIX) || either("/opt/orivel", "/opt/lumen");
export const POLICY_FILE = (process.env.ORIVEL_UPDATE_POLICY || process.env.LUMEN_UPDATE_POLICY) || either("/etc/orivel/update.json", "/etc/lumen/update.json");
/** The admin command: /usr/local/bin/orivel, or lumen on installs from before the rename. */
export const CLI = either("/usr/local/bin/orivel", "/usr/local/bin/lumen");
/** The systemd unit's name: orivel, or lumen on installs from before the rename. */
export const SERVICE = process.env.ORIVEL_SERVICE || (fs.existsSync("/etc/systemd/system/orivel.service") || !fs.existsSync("/etc/systemd/system/lumen.service") ? "orivel" : "lumen");
const KEEP_RELEASES = 3;

export const DEFAULT_POLICY = {
	// Public keys (base64 SPKI, from `orivel release-key`) trusted to sign releases.
	publicKeys: [],
	// Refuse unsigned zips even from the root-only inbox / command line.
	requireSignature: false,
	// Optional release feed: a JSON document {version, url, sig} (sig = signature of the zip). Always signature-checked.
	feedUrl: "",
	// When an update can't be hot-applied (new Node ABI, incompatible state): "never" (tell me),
	// "now" (graceful restart straight away) or "HH:MM" (graceful restart at that local time).
	restart: "never",
	quitMessage: "Orivel is updating — back in a moment",
};

export function loadPolicy() {
	try {
		return { ...DEFAULT_POLICY, ...JSON.parse(fs.readFileSync(POLICY_FILE, "utf8")) };
	} catch (e) {
		if (e.code !== "ENOENT") throw new Error(`${POLICY_FILE}: ${e.message}`);
		return { ...DEFAULT_POLICY };
	}
}

const log = (...a) => console.log(...a);
// npm (and node) must be the ones next to the Node running Orivel: a server may keep an older
// system Node for other software (e.g. Node 20 for The Lounge) with Orivel's own Node elsewhere.
const runEnv = () => ({ ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ""}` });
const run = (cmd, args, o = {}) => {
	const r = spawnSync(cmd, args, { stdio: o.quiet ? "pipe" : "inherit", encoding: "utf8", env: runEnv(), ...o });
	if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
	if (r.status !== 0) {
		const out = [r.stderr, r.stdout].filter((x) => x && x.trim()).join("\n").trim();
		throw new Error(`${cmd} ${args.join(" ")} failed${out ? ":\n" + out.slice(-1500) : ` (exit ${r.status})`}`);
	}
	return r.stdout || "";
};

export function compareVersions(a, b) {
	const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
	const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
	return 0;
}

export function currentRelease() {
	try {
		return fs.realpathSync(path.join(PREFIX, "current"));
	} catch {
		return null;
	}
}

// ---------------- signatures (ed25519) ----------------

export function generateKey(privFile) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	fs.mkdirSync(path.dirname(path.resolve(privFile)), { recursive: true });
	fs.writeFileSync(privFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
	return publicKey.export({ type: "spki", format: "der" }).toString("base64");
}

export function signFile(file, privFile) {
	const key = crypto.createPrivateKey(fs.readFileSync(privFile));
	const sig = crypto.sign(null, fs.readFileSync(file), key).toString("base64");
	fs.writeFileSync(file + ".sig", sig + "\n");
	return file + ".sig";
}

export function verifyFile(file, sigB64, publicKeys) {
	const data = fs.readFileSync(file);
	const sig = Buffer.from(String(sigB64).trim(), "base64");
	for (const k of publicKeys || []) {
		try {
			const key = crypto.createPublicKey({ key: Buffer.from(k, "base64"), format: "der", type: "spki" });
			if (crypto.verify(null, data, key, sig)) return true;
		} catch {}
	}
	return false;
}

function checkSignature(zip, policy, { required }) {
	const sigFile = zip + ".sig";
	const has = fs.existsSync(sigFile);
	if (!has) {
		if (required || policy.requireSignature) throw new Error(`${path.basename(zip)} is not signed (${sigFile} missing) and ${required ? "feed updates" : POLICY_FILE} require a signature`);
		return "unsigned";
	}
	if (!policy.publicKeys.length) throw new Error(`${path.basename(zip)} has a signature but no publicKeys are configured in ${POLICY_FILE}`);
	if (!verifyFile(zip, fs.readFileSync(sigFile, "utf8"), policy.publicKeys)) throw new Error(`BAD SIGNATURE on ${path.basename(zip)} — not installing`);
	return "signature ok";
}

// ---------------- staging ----------------

function extract(zip, into) {
	fs.mkdirSync(into, { recursive: true });
	if (/\.(tar\.gz|tgz)$/i.test(zip)) return run("tar", ["-xzf", zip, "-C", into, "--no-same-owner"], { quiet: true });
	try {
		run("unzip", ["-q", "-o", zip, "-d", into], { quiet: true });
	} catch (e) {
		if (!/ENOENT/.test(e.message)) throw e;
		run("python3", ["-I", "-m", "zipfile", "-e", zip, into], { quiet: true });
	}
}

/** The release root inside an extracted archive (zips usually contain one top folder). */
function findRoot(dir) {
	if (fs.existsSync(path.join(dir, "package.json"))) return dir;
	const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
	for (const d of subs) if (fs.existsSync(path.join(dir, d.name, "package.json"))) return path.join(dir, d.name);
	throw new Error("no package.json in the archive — is this an Orivel release?");
}

function assertNoEscapes(dir) {
	// Archive entries must not be symlinks pointing outside the release.
	const walk = (d) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isSymbolicLink()) {
				const t = path.resolve(d, fs.readlinkSync(p));
				if (!t.startsWith(dir + path.sep)) throw new Error(`archive contains a link out of the release: ${path.relative(dir, p)}`);
			} else if (e.isDirectory() && e.name !== "node_modules") walk(p);
		}
	};
	walk(dir);
}

/** Extract + verify + install dependencies + build if needed. Returns the release folder. */
export function stage(src, { policy = loadPolicy(), signatureRequired = false, serviceUser } = {}) {
	src = path.resolve(src);
	let tmp = null;
	let root;
	let sigNote = "local folder";
	if (fs.statSync(src).isDirectory()) root = src;
	else {
		sigNote = checkSignature(src, policy, { required: signatureRequired });
		fs.mkdirSync(path.join(PREFIX, "releases"), { recursive: true });
		tmp = fs.mkdtempSync(path.join(PREFIX, "releases", ".tmp-")); // same filesystem, so the final rename works
		try {
			extract(src, tmp);
			root = findRoot(tmp);
			assertNoEscapes(root);
		} catch (e) {
			fs.rmSync(tmp, { recursive: true, force: true });
			throw e;
		}
	}
	const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
	if (!["orivel-irc", "lumen-irc" /* releases from before the rename (rollback) */].includes(pkg.name) || !/^\d+\.\d+\.\d+/.test(pkg.version || "")) throw new Error("not an Orivel release (package.json)");
	const version = pkg.version;
	log(`Release ${version} (${sigNote})`);

	const releases = path.join(PREFIX, "releases");
	fs.mkdirSync(releases, { recursive: true });
	let dest = path.join(releases, version);
	const cur = currentRelease();
	if (fs.existsSync(dest)) {
		if (dest === cur) dest = path.join(releases, `${version}-${Date.now().toString(36)}`); // reinstall of the running version
		else fs.rmSync(dest, { recursive: true, force: true });
	}
	const work = dest + ".partial";
	fs.rmSync(work, { recursive: true, force: true });
	if (root === src) run("cp", ["-a", src + "/.", work], { quiet: true });
	else fs.renameSync(root, work);
	// The service user must be able to read the release. A zip with files at the top level made the
	// extraction folder itself (mkdtemp: 0700) the release root — unreadable, so the pre-flight failed.
	fs.chmodSync(work, 0o755);
	for (const junk of [".git"]) fs.rmSync(path.join(work, junk), { recursive: true, force: true });

	// Dependencies: reuse the running release's node_modules when the lockfile is identical
	// (no network needed); otherwise npm ci.
	const sameLock = cur && fs.existsSync(path.join(cur, "node_modules")) && sameDeps(path.join(cur, "package-lock.json"), path.join(work, "package-lock.json"));
	const haveClient = fs.existsSync(path.join(work, "client", "dist", "index.html"));
	if (sameLock && haveClient) {
		log("Dependencies unchanged — reusing them");
		run("cp", ["-a", path.join(cur, "node_modules"), path.join(work, "node_modules")], { quiet: true });
	} else if (haveClient) {
		log("Installing dependencies (npm ci --omit=dev)…");
		// --ignore-scripts: this runs as root, and a package's install script would run as root too.
		run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: work, quiet: true });
	} else {
		log("Installing dependencies and building the web client…");
		run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: work, quiet: true });
		run("npm", ["run", "build", "--silent"], { cwd: work, quiet: true });
		run("npm", ["prune", "--omit=dev", "--no-audit", "--no-fund"], { cwd: work, quiet: true });
	}
	if (process.getuid?.() === 0) {
		run("chown", ["-R", "root:root", work], { quiet: true });
		run("chmod", ["-R", "go-w", work], { quiet: true });
	}

	// Pre-flight in a separate, unprivileged process: does the new code even load and work?
	log("Pre-flight check…");
	const node = process.execPath;
	const args = [path.join(work, "bin", "orivel.js"), "selftest", "--json"];
	const asUser = process.getuid?.() === 0 && serviceUser ? ["runuser", ["-u", serviceUser, "--", node, ...args]] : [node, args];
	// Run from inside the release (the service user may not be able to read the current directory or $HOME).
	const out = run(asUser[0], asUser[1], { quiet: true, cwd: work, env: { ...process.env, ORIVEL_CODE: work, HOME: work } });
	const st = JSON.parse(out.trim().split("\n").pop());
	if (!st.ok) throw new Error("pre-flight failed: " + (st.error || "unknown"));

	fs.renameSync(work, dest);
	if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
	return { dir: dest, version, selftest: st };
}

/** Same dependency tree? (package-lock.json also records Orivel's own version, which always changes.) */
function sameDeps(a, b) {
	try {
		const strip = (f) => {
			const l = JSON.parse(fs.readFileSync(f, "utf8"));
			delete l.version;
			if (l.packages?.[""]) delete l.packages[""].version;
			return JSON.stringify(l);
		};
		return strip(a) === strip(b);
	} catch {
		return false;
	}
}

function fileEq(a, b) {
	try {
		return crypto.createHash("sha256").update(fs.readFileSync(a)).digest("hex") === crypto.createHash("sha256").update(fs.readFileSync(b)).digest("hex");
	} catch {
		return false;
	}
}

function pointCurrent(dir) {
	const link = path.join(PREFIX, "current");
	const tmp = link + ".new";
	fs.rmSync(tmp, { force: true });
	fs.symlinkSync(path.relative(PREFIX, dir), tmp);
	fs.renameSync(tmp, link); // atomic
}

function prune() {
	const releases = path.join(PREFIX, "releases");
	const cur = currentRelease();
	const all = fs
		.readdirSync(releases)
		.filter((n) => !n.endsWith(".partial") && !n.startsWith("."))
		.map((n) => path.join(releases, n))
		.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
	for (const d of all.slice(KEEP_RELEASES)) if (d !== cur) fs.rmSync(d, { recursive: true, force: true });
}

// ---------------- activation ----------------

/**
 * Make `dir` the running release: hot-update the live service if possible; otherwise follow the
 * restart policy. Returns a human-readable result.
 */
export async function activate(dir, { home, policy = loadPolicy(), restart } = {}) {
	const prev = currentRelease();
	let live = null;
	try {
		live = await request(home, { cmd: "status" }, 5000);
	} catch {}
	if (!live) {
		pointCurrent(dir);
		prune();
		return { mode: "installed", note: "Orivel isn't running; the new release will be used when it starts." };
	}
	let r;
	try {
		r = await request(home, { cmd: "hotload", dir }, 90_000);
	} catch (e) {
		if (/unknown command hotload/.test(e.message)) r = { applied: false, needsRestart: "the running Orivel (" + live.status.version + ") predates hot updates" };
		else throw new Error(`${e.message}\nThe running service is still on the old release; ${dir} was left installed but not activated.`);
	}
	if (r.applied) {
		pointCurrent(dir);
		prune();
		return { mode: "hot", note: `Hot-updated ${r.from} → ${r.to} with no IRC disconnects (${r.kept} connection(s) kept). Browser tabs reload by themselves.` };
	}
	// Needs a restart.
	pointCurrent(dir);
	prune();
	const when = restart || policy.restart;
	const why = r.needsRestart || "a restart is required";
	if (when === "now") {
		await gracefulRestart(home, policy.quitMessage);
		return { mode: "restart", note: `Restarted gracefully (${why}).` };
	}
	if (/^\d{1,2}:\d{2}$/.test(when || "")) {
		scheduleRestart(when);
		return { mode: "scheduled", note: `Installed; ${why}. A graceful restart is scheduled for ${when}.` };
	}
	return { mode: "pending", note: `Installed, but ${why}. Run "sudo orivel restart" when convenient (or "sudo orivel restart --at 04:00"). Previous release kept: ${prev || "-"}` };
}

export async function gracefulRestart(home, message) {
	try {
		await request(home, { cmd: "prepare-restart", message: message || DEFAULT_POLICY.quitMessage }, 5000);
	} catch {}
	run("systemctl", ["restart", SERVICE]);
}

export function scheduleRestart(at) {
	const [h, m] = at.split(":").map(Number);
	const now = new Date();
	const t = new Date(now);
	t.setHours(h, m, 0, 0);
	if (t <= now) t.setDate(t.getDate() + 1);
	const secs = Math.max(60, Math.round((t - now) / 1000));
	spawnSync("systemctl", ["stop", "orivel-scheduled-restart.timer"], { stdio: "ignore" });
	run("systemd-run", ["--unit=orivel-scheduled-restart", `--on-active=${secs}s`, "--timer-property=AccuracySec=1s", CLI, "restart"], { quiet: true });
	return t;
}

/** Install everything waiting in the inbox (oldest first). */
export async function processInbox({ home, serviceUser }) {
	const inbox = path.join(PREFIX, "inbox");
	if (!fs.existsSync(inbox)) return [];
	const st = fs.statSync(inbox);
	// Root-owned; it may be group-writable (a deploy group you scp into), never world-writable.
	if (process.getuid?.() === 0 && (st.uid !== 0 || st.mode & 0o002)) throw new Error(`${inbox} must be owned by root and not world-writable`);
	const list = () =>
		fs
			.readdirSync(inbox)
			.filter((n) => /\.(zip|tar\.gz|tgz)$/i.test(n))
			.map((n) => path.join(inbox, n));
	// An upload may still be in progress (scp writes as it goes): wait until each file has stopped
	// changing for 5 seconds before touching it.
	const deadline = Date.now() + 15 * 60_000;
	let files = list();
	for (;;) {
		const sizes = new Map(files.map((f) => [f, fs.statSync(f).size]));
		await new Promise((r) => setTimeout(r, 5000));
		files = list();
		const settled = files.every((f) => sizes.get(f) === fs.statSync(f).size && Date.now() - fs.statSync(f).mtimeMs >= 5000);
		if (settled || Date.now() > deadline) break;
	}
	files.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
	const results = [];
	const done = path.join(inbox, "done");
	fs.mkdirSync(done, { recursive: true });
	for (const f of files) {
		let res;
		try {
			const s = stage(f, { serviceUser });
			res = { file: path.basename(f), version: s.version, ...(await activate(s.dir, { home })) };
		} catch (e) {
			res = { file: path.basename(f), error: e.message };
		}
		results.push(res);
		for (const x of [f, f + ".sig"]) if (fs.existsSync(x)) fs.renameSync(x, path.join(done, `${Date.now()}-${path.basename(x)}${res.error ? ".failed" : ""}`));
	}
	return results;
}

/** Check the signed release feed; download + install when it has a newer version. */
export async function checkFeed({ home, serviceUser, policy = loadPolicy() }) {
	if (!policy.feedUrl) return { mode: "off", note: `No feedUrl in ${POLICY_FILE}` };
	if (!policy.publicKeys.length) throw new Error(`feedUrl is set but no publicKeys in ${POLICY_FILE} — feed updates must be signed`);
	const feed = await (await fetch(policy.feedUrl, { signal: AbortSignal.timeout(20000) })).json();
	const running = JSON.parse(fs.readFileSync(path.join(currentRelease() || PREFIX, "package.json"), "utf8")).version;
	if (!feed?.version || compareVersions(feed.version, running) <= 0) return { mode: "up-to-date", note: `Up to date (${running}; feed has ${feed?.version || "?"})` };
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-feed-"));
	const zip = path.join(tmp, `orivel-${feed.version}.zip`);
	const res = await fetch(new URL(feed.url, policy.feedUrl), { signal: AbortSignal.timeout(300000) });
	if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
	fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
	fs.writeFileSync(zip + ".sig", String(feed.sig || ""));
	try {
		const s = stage(zip, { policy, signatureRequired: true, serviceUser });
		return { version: s.version, ...(await activate(s.dir, { home, policy })) };
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

/** Go back to the previous release. */
export async function rollback({ home }) {
	const releases = path.join(PREFIX, "releases");
	const cur = currentRelease();
	const prev = fs
		.readdirSync(releases)
		.filter((n) => !n.endsWith(".partial") && !n.startsWith("."))
		.map((n) => path.join(releases, n))
		.filter((d) => d !== cur && fs.existsSync(path.join(d, "server", "cli.js")))
		.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
	if (!prev) throw new Error("no previous release to roll back to");
	fs.utimesSync(prev, new Date(), new Date()); // keep it from being pruned
	return { to: path.basename(prev), ...(await activate(prev, { home })) };
}
