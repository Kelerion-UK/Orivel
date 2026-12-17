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
	// `orivel update --latest` needs a signature from a trusted key. true restores the old behaviour for it: an
	// unsigned release is accepted on the strength of the SHA-256 published next to it (same GitHub release, so no proof).
	allowUnsigned: false,
	// Optional release feed: a JSON document {version, url, sig} (sig = signature of the zip). Always signature-checked.
	feedUrl: "",
	// When an update can't be hot-applied (new Node ABI, incompatible state): "never" (tell me),
	// "now" (graceful restart straight away) or "HH:MM" (graceful restart at that local time).
	restart: "never",
	quitMessage: "Orivel is updating — back in a moment",
	// New releases on GitHub (releaseRepo). updateCheck: look for them and say so (journal, `orivel status`, and
	// the web app for the users in config.json "admins"); only that this server exists reaches GitHub.
	// autoUpdate: also install them, but only releases signed by a trusted key (RELEASE_KEYS for the official
	// repo, or publicKeys). checkEvery: how often, e.g. "30m", "6h", "1d" (at least 15 minutes).
	updateCheck: true,
	autoUpdate: false,
	checkEvery: "24h",
	releaseRepo: "Kelerion-UK/Orivel",
};

/** Public keys that sign the official releases on GitHub (base64 SPKI ed25519). The private half never
 *  leaves the release machine. Replacing it means shipping the new key in a release signed with this one. */
export const RELEASE_KEYS = ["MCowBQYDK2VwAyEAqfYbtFZwQAvID9gouIxJBXzS8L/OhioEwMyWgKm+4U4="];
export const OFFICIAL_REPO = "Kelerion-UK/Orivel";
/** What the last GitHub check found; written by root, read by the service (`orivel status`, admins' web app). */
export const STATUS_FILE = path.join(PREFIX, "update-status.json");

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

/**
 * The npm commands that install dependencies (and build the client when the release has no dist).
 * As root they run as the service user in a work dir and cache that it owns, so a dependency's code never runs as root.
 * Install scripts are off everywhere: only fsevents (macOS) has one, and the Vite build doesn't need it.
 */
export function installSteps({ haveClient, asRoot, serviceUser, work, cache }) {
	const drop = asRoot && serviceUser;
	// Through env(1) after the switch: runuser resets HOME to the service user's own home
	const as = drop ? ["-u", serviceUser, "--", "env", `HOME=${cache}`, `npm_config_cache=${path.join(cache, "npm")}`] : [];
	const npm = (args) => (drop ? ["runuser", [...as, "npm", ...args], { cwd: work, quiet: true }] : ["npm", args, { cwd: work, quiet: true }]);
	const steps = drop ? [["chown", ["-R", `${serviceUser}:`, work, cache], { quiet: true }]] : [];
	const quiet = ["--no-audit", "--no-fund"];
	if (haveClient) return [...steps, npm(["ci", "--omit=dev", "--ignore-scripts", ...quiet])];
	return [...steps, npm(["ci", "--ignore-scripts", ...quiet]), npm(["run", "build", "--silent"]), npm(["prune", "--omit=dev", "--ignore-scripts", ...quiet])];
}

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
	// The same keys the GitHub check trusts: yours (publicKeys) and, while releaseRepo is the official one, the
	// official release key. A hand-downloaded official zip with its .sig next to it needs no setup.
	const keys = trustedKeys(policy);
	if (!keys.length) throw new Error(`${path.basename(zip)} has a signature but no publicKeys are configured in ${POLICY_FILE}`);
	if (!verifyFile(zip, fs.readFileSync(sigFile, "utf8"), keys)) throw new Error(`BAD SIGNATURE on ${path.basename(zip)} — not installing`);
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
export function stage(src, { policy = loadPolicy(), signatureRequired = false, serviceUser, expectVersion, trial = false } = {}) {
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
	// Whatever fails from here on (not a release, wrong version, npm, the pre-flight) leaves nothing behind:
	// prune() and rollback() skip ".tmp-*" and "*.partial", so a retried broken release left a copy per attempt
	let work = null;
	try {
		const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
		if (!["orivel-irc", "lumen-irc" /* releases from before the rename (rollback) */].includes(pkg.name) || !/^\d+\.\d+\.\d+$/.test(pkg.version || "")) throw new Error("not an Orivel release (package.json)");
		const version = pkg.version;
		// Signatures cover the zip bytes only: without this an old signed zip uploaded under a newer tag would install
		if (expectVersion != null && version !== String(expectVersion)) throw new Error(`release says it is ${version} but ${expectVersion} was expected — not installing`);
		log(`Release ${version} (${sigNote})`);

		const releases = path.join(PREFIX, "releases");
		fs.mkdirSync(releases, { recursive: true });
		let dest = path.join(releases, version);
		const cur = currentRelease();
		// Reinstalling the running version goes beside it. Another existing copy of this version is only
		// replaced once the new one has passed its checks: a failed install used to have deleted it already
		if (trial) dest = path.join(releases, `.trial-${version}-${Date.now().toString(36)}`);
		else if (fs.existsSync(dest) && dest === cur) dest = path.join(releases, `${version}-${Date.now().toString(36)}`);
		work = dest + ".partial";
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
		} else {
			log(haveClient ? "Installing dependencies (npm ci --omit=dev)…" : "Installing dependencies and building the web client…");
			const asRoot = process.getuid?.() === 0;
			const cache = asRoot && serviceUser ? fs.mkdtempSync(dest + ".npm-") : null;
			try {
				for (const [cmd, args, o] of installSteps({ haveClient, asRoot, serviceUser, work, cache })) run(cmd, args, o);
			} finally {
				if (cache) fs.rmSync(cache, { recursive: true, force: true });
			}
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

		fs.rmSync(dest, { recursive: true, force: true });
		fs.renameSync(work, dest);
		return { dir: dest, version, selftest: st };
	} catch (e) {
		if (work) fs.rmSync(work, { recursive: true, force: true });
		throw e;
	} finally {
		if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
	}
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

/** A dry run: stage the release under a hidden name, run `check` on it, then remove it. It must leave the
 *  releases as they were: rollback takes the newest folder, so a leftover copy became its target, and a
 *  normal stage replaces an existing copy of the same version. */
export async function tryRelease(src, check, opts = {}) {
	const staged = stage(src, { ...opts, trial: true });
	try {
		return { version: staged.version, result: await check(staged.dir) };
	} finally {
		fs.rmSync(staged.dir, { recursive: true, force: true });
	}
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
	pruneDone(done);
	return results;
}

/** inbox/done keeps what was processed, for reference: the newest few, not every zip ever uploaded. */
export function pruneDone(done, keep = KEEP_RELEASES * 2) {
	const names = fs.readdirSync(done).filter((n) => /^\d+-/.test(n));
	names.sort((a, b) => parseInt(b, 10) - parseInt(a, 10) || b.localeCompare(a));
	for (const n of names.slice(keep)) fs.rmSync(path.join(done, n), { force: true });
}

/** Check the signed release feed; download + install when it has a newer version. */
export async function checkFeed({ home, serviceUser, policy = loadPolicy() }) {
	if (!policy.feedUrl) return { mode: "off", note: `No feedUrl in ${POLICY_FILE}` };
	if (!policy.publicKeys.length) throw new Error(`feedUrl is set but no publicKeys in ${POLICY_FILE} — feed updates must be signed`);
	const feed = await (await fetch(policy.feedUrl, { signal: AbortSignal.timeout(20000) })).json();
	const running = JSON.parse(fs.readFileSync(path.join(currentRelease() || PREFIX, "package.json"), "utf8")).version;
	if (!feed?.version || compareVersions(feed.version, running) <= 0) return { mode: "up-to-date", note: `Up to date (${running}; feed has ${feed?.version || "?"})` };
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-feed-"));
	try {
		const zip = path.join(tmp, `orivel-${feed.version}.zip`);
		const res = await fetch(new URL(feed.url, policy.feedUrl), { signal: AbortSignal.timeout(300000) });
		if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
		fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
		fs.writeFileSync(zip + ".sig", String(feed.sig || ""));
		const s = stage(zip, { policy, signatureRequired: true, serviceUser, expectVersion: feed.version });
		return { version: s.version, ...(await activate(s.dir, { home, policy })) };
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

// ---------------- GitHub releases ----------------

// How often the check may run. GitHub allows 60 unauthenticated API requests an hour per address, so a GitHub
// check is never more often than every 5 minutes (12 an hour); your own feed ("feedUrl") has no such limit.
const MIN_EVERY = 60_000;
export const MIN_EVERY_GITHUB = 5 * 60_000;
/** The shortest interval this policy allows: 1 minute with your own feed, 5 with GitHub. */
export const minEvery = (policy) => (policy?.feedUrl ? MIN_EVERY : MIN_EVERY_GITHUB);
/** "30m", "6h", "1d", "90" (minutes) → milliseconds; null if it isn't a sensible interval. */
export function parseEvery(s) {
	const m = /^\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)?\s*$/i.exec(String(s ?? ""));
	if (!m) return null;
	const unit = (m[2] || "m")[0].toLowerCase();
	const ms = Math.round(+m[1] * { m: 60_000, h: 3_600_000, d: 86_400_000 }[unit]);
	return ms >= MIN_EVERY && ms <= 90 * 86_400_000 ? ms : null;
}
const everyMs = (policy) => Math.max(minEvery(policy), parseEvery(policy.checkEvery) ?? 86_400_000);
const fmtEvery = (ms) => (ms % 86_400_000 === 0 ? `${ms / 86_400_000}d` : ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : `${Math.round(ms / 60_000)}m`);

export function readUpdateStatus(file = STATUS_FILE) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}
function writeUpdateStatus(st, file = STATUS_FILE) {
	try {
		fs.writeFileSync(file + ".tmp", JSON.stringify(st, null, "\t") + "\n", { mode: 0o644 });
		fs.renameSync(file + ".tmp", file);
	} catch {} // a read-only or missing PREFIX (dev checkout) just means nothing is remembered
}
const runningVersion = () => {
	try {
		return JSON.parse(fs.readFileSync(path.join(currentRelease() || PREFIX, "package.json"), "utf8")).version;
	} catch {
		return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
	}
};
const trustedKeys = (policy) => [...(policy.publicKeys || []), ...(policy.releaseRepo === OFFICIAL_REPO ? RELEASE_KEYS : [])];

/** The newest published release of `repo`: {version, page, zip, sig, sha256} (asset URLs, null if absent). */
export async function latestRelease(repo, { fetchImpl = fetch } = {}) {
	if (!/^[A-Za-z0-9][\w-]*\/[A-Za-z0-9_][\w.-]*$/.test(repo || "") || repo.includes("..")) throw new Error(`releaseRepo "${repo}" isn't owner/name`);
	const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
		headers: { Accept: "application/vnd.github+json", "User-Agent": "Orivel-update-check" },
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) {
		const err = new Error(`GitHub answered HTTP ${res.status} for ${repo}'s latest release`);
		// Rate limited: wait for GitHub's reset time (or an hour) before asking again
		if ((res.status === 403 || res.status === 429) && (res.headers?.get?.("x-ratelimit-remaining") === "0" || res.status === 429)) {
			const reset = Number(res.headers?.get?.("x-ratelimit-reset")) * 1000;
			err.retryAt = reset > Date.now() ? reset : Date.now() + 3_600_000;
		}
		throw err;
	}
	const r = await res.json();
	const version = String(r?.tag_name || "").replace(/^v/, "");
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`the latest release's tag "${r?.tag_name}" isn't a version`);
	// Only GitHub's own download links for this repo and tag: never somewhere the release text points to
	const base = `https://github.com/${repo}/releases/download/`;
	const asset = (name) => (r.assets || []).find((a) => a?.name === name && String(a.browser_download_url || "").startsWith(base))?.browser_download_url || null;
	const zip = `orivel-${version}.zip`;
	return { version, page: String(r.html_url || "").startsWith(`https://github.com/${repo}/`) ? r.html_url : `https://github.com/${repo}/releases`, zip: asset(zip), sig: asset(zip + ".sig"), sha256: asset(zip + ".sha256") };
}

async function download(url, file, { fetchImpl = fetch, maxBytes = 200 * 1024 * 1024 } = {}) {
	const res = await fetchImpl(url, { headers: { "User-Agent": "Orivel-update-check" }, signal: AbortSignal.timeout(300_000) });
	if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length > maxBytes) throw new Error("download is larger than any release should be");
	fs.writeFileSync(file, buf);
}

/** Download the latest release and install it. `requireSig`: only a signature from a trusted key will do
 *  (automatic updates, and `--latest` unless allowUnsigned); otherwise a signature is checked when there is one and
 *  the published SHA-256 when there isn't. */
// With `check`, the release is downloaded, verified and staged out of the way, check(dir) runs, and it's
// removed again: `update --latest --dry-run`.
async function installRelease(rel, { home, serviceUser, policy, requireSig, fetchImpl, check }) {
	if (!rel.zip) throw new Error(`release ${rel.version} has no orivel-${rel.version}.zip`);
	const keys = trustedKeys(policy);
	if (requireSig && !rel.sig) throw new Error(`release ${rel.version} isn't signed, so it isn't installed (automatic updates and \`update --latest\` need a signature from a trusted key: publicKeys in ${POLICY_FILE}; "allowUnsigned": true lets \`update --latest\` install it after checking the published SHA-256)`);
	if (requireSig && !keys.length) throw new Error(`no key to check release signatures with (publicKeys in ${POLICY_FILE})`);
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-gh-"));
	const zip = path.join(tmp, `orivel-${rel.version}.zip`);
	try {
		await download(rel.zip, zip, { fetchImpl });
		if (rel.sig) await download(rel.sig, zip + ".sig", { fetchImpl, maxBytes: 4096 });
		else if (rel.sha256) {
			await download(rel.sha256, zip + ".sha256", { fetchImpl, maxBytes: 4096 });
			const want = fs.readFileSync(zip + ".sha256", "utf8").trim().split(/\s+/)[0];
			const got = crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
			if (want !== got) throw new Error(`orivel-${rel.version}.zip doesn't match its published SHA-256 — not installing`);
		}
		const opts = { policy: { ...policy, publicKeys: keys }, signatureRequired: requireSig, serviceUser, expectVersion: rel.version };
		if (check) return tryRelease(zip, check, opts);
		const s = stage(zip, opts);
		return { version: s.version, ...(await activate(s.dir, { home, policy })) };
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

/** The GitHub check (`orivel update --check`; the timer passes `timer`, which only acts once checkEvery has
 *  passed since the last check). Says what it found, and installs it when autoUpdate is on. */
export async function checkGithub({ home, serviceUser, policy = loadPolicy(), timer = false, now = Date.now(), fetchImpl = fetch, statusFile = STATUS_FILE } = {}) {
	if (!policy.updateCheck && !policy.autoUpdate) return { mode: "off", note: `Update checks are off (updateCheck in ${POLICY_FILE})` };
	const every = everyMs(policy);
	const prev = readUpdateStatus(statusFile) || {};
	if (timer && prev.lastCheck && now - Date.parse(prev.lastCheck) < every - Math.min(60_000, every / 2)) return { mode: "not-due", note: "" };
	if (timer && prev.retryAt && now < Date.parse(prev.retryAt)) return { mode: "not-due", note: "" }; // GitHub's rate limit
	const running = runningVersion();
	const st = { lastCheck: new Date(now).toISOString(), running, every: fmtEvery(every), autoUpdate: !!policy.autoUpdate };
	try {
		const rel = await latestRelease(policy.releaseRepo, { fetchImpl });
		Object.assign(st, { latest: rel.version, page: rel.page, signed: !!rel.sig });
		if (compareVersions(rel.version, running) <= 0) {
			writeUpdateStatus(st, statusFile);
			return { mode: "up-to-date", note: `Up to date (${running}; latest release ${rel.version})` };
		}
		if (!policy.autoUpdate) {
			writeUpdateStatus(st, statusFile);
			return { mode: "available", version: rel.version, note: `Orivel ${rel.version} is available (running ${running}): ${rel.page}\nInstall it with: sudo ${path.basename(CLI)} update --latest` };
		}
		const r = await installRelease(rel, { home, serviceUser, policy, requireSig: true, fetchImpl });
		Object.assign(st, { running: r.version, installed: { version: r.version, at: new Date().toISOString(), note: r.note } });
		writeUpdateStatus(st, statusFile);
		return { mode: "installed", version: r.version, note: `Installed ${r.version} automatically: ${r.note}` };
	} catch (e) {
		st.error = e.message;
		if (e.retryAt) st.retryAt = new Date(e.retryAt).toISOString();
		writeUpdateStatus({ ...prev, ...st }, statusFile);
		throw e;
	}
}

/** `sudo orivel update --latest`: install the newest GitHub release now (the admin's own choice). */
export async function installLatest({ home, serviceUser, policy = loadPolicy(), fetchImpl = fetch, check } = {}) {
	const rel = await latestRelease(policy.releaseRepo, { fetchImpl });
	const running = runningVersion();
	if (compareVersions(rel.version, running) <= 0) return { note: `Already up to date (${running}; latest release ${rel.version})` };
	return installRelease(rel, { home, serviceUser, policy, requireSig: !policy.allowUnsigned || policy.requireSignature, fetchImpl, check });
}

/** The check timer runs every checkEvery (a drop-in, so it also replaces the daily time older units had). */
export function applyCheckTimer(policy, { dir = "/etc/systemd/system" } = {}) {
	const timer = `${SERVICE}-update-check.timer`;
	if (!fs.existsSync(path.join(dir, timer))) return false; // not installed with deploy/install.sh
	const every = everyMs(policy);
	fs.mkdirSync(path.join(dir, timer + ".d"), { recursive: true });
	fs.writeFileSync(path.join(dir, timer + ".d", "every.conf"), `# Written by "${path.basename(CLI)} auto-update / update-check": checkEvery in ${POLICY_FILE}\n[Timer]\nOnCalendar=\nOnBootSec=5min\nOnUnitActiveSec=${Math.round(every / 60_000)}min\nRandomizedDelaySec=${Math.min(10, Math.round(every / 600_000))}min\n`);
	spawnSync("systemctl", ["daemon-reload"], { stdio: "ignore" });
	spawnSync("systemctl", policy.updateCheck || policy.autoUpdate ? ["enable", "--now", timer] : ["stop", timer], { stdio: "ignore" });
	if (policy.updateCheck || policy.autoUpdate) spawnSync("systemctl", ["restart", timer], { stdio: "ignore" });
	return true;
}

/** `sudo orivel auto-update on|off [every]`, `orivel update-check on|off`: change update.json (root only). */
export function setUpdatePolicy(changes) {
	let cur = {};
	try {
		cur = JSON.parse(fs.readFileSync(POLICY_FILE, "utf8"));
	} catch (e) {
		if (e.code !== "ENOENT") throw new Error(`${POLICY_FILE}: ${e.message}`);
	}
	if ("checkEvery" in changes && parseEvery(changes.checkEvery) == null) throw new Error(`"${changes.checkEvery}" isn't an interval: use e.g. 30m, 6h or 1d (at least 1m with your own feedUrl, 5m from GitHub)`);
	const next = { ...cur, ...changes };
	fs.mkdirSync(path.dirname(POLICY_FILE), { recursive: true });
	fs.writeFileSync(POLICY_FILE + ".tmp", JSON.stringify(next, null, "\t") + "\n", { mode: 0o644 });
	fs.renameSync(POLICY_FILE + ".tmp", POLICY_FILE);
	return { ...DEFAULT_POLICY, ...next };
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
