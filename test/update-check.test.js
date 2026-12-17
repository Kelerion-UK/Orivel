// New releases on GitHub: the check says so, automatic updates install only signed ones, and the interval
// is the admin's. GitHub is faked here; signatures are real ed25519.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-upd-"));
process.env.ORIVEL_PREFIX = path.join(tmp, "opt");
process.env.ORIVEL_UPDATE_POLICY = path.join(tmp, "update.json");
fs.mkdirSync(process.env.ORIVEL_PREFIX);
const up = await import("../server/updater.js");
const running = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bump = (v) => v.replace(/(\d+)$/, (n) => +n + 1);
const statusFile = path.join(tmp, "status.json");

/** A fake api.github.com + release downloads. */
function github({ version, files = {}, assets = Object.keys(files), urlBase } = {}) {
	const calls = [];
	const base = urlBase || `https://github.com/Kelerion-UK/Orivel/releases/download/v${version}/`;
	const fetchImpl = async (url) => {
		calls.push(String(url));
		if (String(url).startsWith("https://api.github.com/repos/Kelerion-UK/Orivel/releases/latest"))
			return new Response(JSON.stringify({ tag_name: "v" + version, html_url: `https://github.com/Kelerion-UK/Orivel/releases/tag/v${version}`, assets: assets.map((n) => ({ name: n, browser_download_url: base + n })) }));
		const name = String(url).slice(base.length);
		return name in files ? new Response(files[name]) : new Response("no", { status: 404 });
	};
	return { fetchImpl, calls };
}
const policy = (o = {}) => ({ ...up.DEFAULT_POLICY, ...o });

test("intervals: minutes, hours, days; 1 minute at the least", () => {
	assert.equal(up.parseEvery("30m"), 1_800_000);
	assert.equal(up.parseEvery("6h"), 21_600_000);
	assert.equal(up.parseEvery("1d"), 86_400_000);
	assert.equal(up.parseEvery("90"), 5_400_000);
	assert.equal(up.parseEvery("1m"), 60_000);
	assert.equal(up.parseEvery("5m"), 300_000);
	for (const bad of ["0", "0.5m", "-1h", "soon", "1w", ""]) assert.equal(up.parseEvery(bad), null, bad);
});

test("GitHub is checked at most every 5 minutes; your own feed every minute", () => {
	assert.equal(up.minEvery(policy()), 300_000);
	assert.equal(up.minEvery(policy({ feedUrl: "https://example.org/feed.json" })), 60_000);
});

test("a 1-minute timer from GitHub only asks every 5 minutes", async () => {
	fs.rmSync(statusFile, { force: true });
	const gh = github({ version: running });
	const t0 = Date.parse("2026-12-17T10:00:00Z");
	const p = policy({ checkEvery: "1m" });
	for (let i = 0; i <= 5; i++) await up.checkGithub({ policy: p, statusFile, fetchImpl: gh.fetchImpl, timer: true, now: t0 + i * 60_000 });
	assert.equal(gh.calls.filter((u) => String(u).includes("api.github.com")).length, 2); // at 0 and 5 minutes
});

test("rate limited by GitHub: waits until GitHub's reset time", async () => {
	fs.rmSync(statusFile, { force: true });
	const t0 = Date.now();
	const reset = Math.floor((t0 + 30 * 60_000) / 1000);
	let calls = 0;
	const fetchImpl = async () => (calls++, { ok: false, status: 403, headers: new Map([["x-ratelimit-remaining", "0"], ["x-ratelimit-reset", String(reset)]]) });
	const p = policy({ checkEvery: "5m" });
	await assert.rejects(up.checkGithub({ policy: p, statusFile, fetchImpl, timer: true, now: t0 }), /HTTP 403/);
	assert.equal(calls, 1);
	const r = await up.checkGithub({ policy: p, statusFile, fetchImpl, timer: true, now: t0 + 10 * 60_000 });
	assert.equal(r.mode, "not-due");
	assert.equal(calls, 1);
	await assert.rejects(up.checkGithub({ policy: p, statusFile, fetchImpl, timer: true, now: t0 + 31 * 60_000 }), /HTTP 403/);
	assert.equal(calls, 2);
});

test("a newer release is reported, an older or equal one isn't", async () => {
	fs.rmSync(statusFile, { force: true });
	let r = await up.checkGithub({ policy: policy(), statusFile, fetchImpl: github({ version: running }).fetchImpl });
	assert.equal(r.mode, "up-to-date");
	const v = bump(running);
	r = await up.checkGithub({ policy: policy(), statusFile, fetchImpl: github({ version: v }).fetchImpl });
	assert.equal(r.mode, "available");
	assert.match(r.note, new RegExp(`${v.replace(/\./g, "\\.")} is available.*update --latest`, "s"));
	const st = up.readUpdateStatus(statusFile);
	assert.equal(st.latest, v);
	assert.equal(st.running, running);
});

test("the timer only checks once the interval has passed", async () => {
	fs.rmSync(statusFile, { force: true });
	const gh = github({ version: running });
	const t0 = Date.parse("2026-12-11T10:00:00Z");
	await up.checkGithub({ policy: policy({ checkEvery: "6h" }), statusFile, fetchImpl: gh.fetchImpl, timer: true, now: t0 });
	const r = await up.checkGithub({ policy: policy({ checkEvery: "6h" }), statusFile, fetchImpl: gh.fetchImpl, timer: true, now: t0 + 2 * 3_600_000 });
	assert.equal(r.mode, "not-due");
	await up.checkGithub({ policy: policy({ checkEvery: "6h" }), statusFile, fetchImpl: gh.fetchImpl, timer: true, now: t0 + 6 * 3_600_000 });
	assert.equal(gh.calls.length, 2, "checked at the start and after 6 hours only");
});

test("off means no request at all", async () => {
	const gh = github({ version: bump(running) });
	const r = await up.checkGithub({ policy: policy({ updateCheck: false, autoUpdate: false }), statusFile, fetchImpl: gh.fetchImpl });
	assert.equal(r.mode, "off");
	assert.equal(gh.calls.length, 0);
});

test("automatic updates refuse an unsigned release, a bad signature and an unknown key", async () => {
	const v = bump(running);
	const zip = Buffer.from("PK not really a zip");
	const keyFile = path.join(tmp, "k.key");
	const pub = up.generateKey(keyFile);
	fs.writeFileSync(path.join(tmp, "z.zip"), zip);
	const goodSig = fs.readFileSync(up.signFile(path.join(tmp, "z.zip"), keyFile), "utf8");
	const otherKey = up.generateKey(path.join(tmp, "other.key"));

	// unsigned: not even downloaded
	let gh = github({ version: v, files: { [`orivel-${v}.zip`]: zip } });
	await assert.rejects(up.checkGithub({ policy: policy({ autoUpdate: true, publicKeys: [pub] }), statusFile, fetchImpl: gh.fetchImpl }), /isn't signed/);
	assert.ok(!gh.calls.some((u) => u.endsWith(".zip")), "unsigned zip never fetched");
	assert.match(up.readUpdateStatus(statusFile).error, /isn't signed/);

	// signed with a key nobody trusts
	gh = github({ version: v, files: { [`orivel-${v}.zip`]: zip, [`orivel-${v}.zip.sig`]: goodSig } });
	await assert.rejects(up.checkGithub({ policy: policy({ autoUpdate: true, publicKeys: [otherKey] }), statusFile, fetchImpl: gh.fetchImpl }), /BAD SIGNATURE/);

	// a trusted key, but the zip was changed after signing
	gh = github({ version: v, files: { [`orivel-${v}.zip`]: Buffer.concat([zip, Buffer.from("x")]), [`orivel-${v}.zip.sig`]: goodSig } });
	await assert.rejects(up.checkGithub({ policy: policy({ autoUpdate: true, publicKeys: [pub] }), statusFile, fetchImpl: gh.fetchImpl }), /BAD SIGNATURE/);

	// no keys at all (a fork's releases with no publicKeys): refused before downloading
	gh = github({ version: v, files: { [`orivel-${v}.zip`]: zip, [`orivel-${v}.zip.sig`]: goodSig } });
	await assert.rejects(up.checkGithub({ policy: policy({ autoUpdate: true, releaseRepo: "someone/fork" }), statusFile, fetchImpl: async (u) => { if (String(u).includes("someone/fork")) return new Response(JSON.stringify({ tag_name: "v" + v, assets: [{ name: `orivel-${v}.zip`, browser_download_url: `https://github.com/someone/fork/releases/download/v${v}/orivel-${v}.zip` }, { name: `orivel-${v}.zip.sig`, browser_download_url: `https://github.com/someone/fork/releases/download/v${v}/orivel-${v}.zip.sig` }] })); return gh.fetchImpl(u); } }), /no key/);
});

test("download links that aren't the repo's own release files are ignored", async () => {
	const v = bump(running);
	const rel = await up.latestRelease("Kelerion-UK/Orivel", { fetchImpl: github({ version: v, assets: [`orivel-${v}.zip`, `orivel-${v}.zip.sig`], urlBase: "https://evil.example/" }).fetchImpl });
	assert.equal(rel.zip, null);
	assert.equal(rel.sig, null);
	const never = async () => assert.fail("no request for a bad repo name");
	for (const bad of ["../x", "a/..", "a/b/c", "", "a"]) await assert.rejects(up.latestRelease(bad, { fetchImpl: never }), /owner\/name/, bad);
});

test("the CLI's on/off writes update.json and keeps what else is in it", () => {
	fs.writeFileSync(process.env.ORIVEL_UPDATE_POLICY, JSON.stringify({ restart: "04:00", publicKeys: ["k"] }));
	const p = up.setUpdatePolicy({ autoUpdate: true, checkEvery: "2h" });
	assert.equal(p.autoUpdate, true);
	const saved = JSON.parse(fs.readFileSync(process.env.ORIVEL_UPDATE_POLICY, "utf8"));
	assert.deepEqual(saved, { restart: "04:00", publicKeys: ["k"], autoUpdate: true, checkEvery: "2h" });
	assert.throws(() => up.setUpdatePolicy({ checkEvery: "30s" }), /at least 1m/);
	const dir = path.join(tmp, "systemd");
	fs.mkdirSync(dir);
	assert.equal(up.applyCheckTimer(p, { dir }), false, "no timer installed: nothing written");
});

test("only admins are told, and only about a newer version", async () => {
	const { OrivelServer } = await import("../server/index.js");
	const { UserSession } = await import("../server/session.js");
	const f = path.join(tmp, "st.json");
	const server = { version: running, config: { admins: ["boss"] }, isAdmin: OrivelServer.prototype.isAdmin };
	server.updateInfo = () => OrivelServer.prototype.updateInfo.call(server, f);
	fs.writeFileSync(f, JSON.stringify({ lastCheck: new Date().toISOString(), latest: bump(running), running, page: "https://github.com/Kelerion-UK/Orivel/releases/tag/vX" }));
	assert.equal(server.updateInfo().available, bump(running));
	const notice = (name) => UserSession.prototype.releaseNotice.call({ server, username: name });
	assert.equal(notice("boss").newRelease.version, bump(running));
	assert.deepEqual(notice("someone"), {});
	fs.writeFileSync(f, JSON.stringify({ lastCheck: new Date().toISOString(), latest: running, running }));
	assert.deepEqual(notice("boss"), {}, "nothing once this server runs it");
	fs.writeFileSync(f, JSON.stringify({ lastCheck: new Date().toISOString(), latest: bump(running), running, page: "https://evil.example/" }));
	assert.equal(server.updateInfo().page, null, "only GitHub pages are linked");
});

test("the official release key is a valid ed25519 public key", () => {
	assert.equal(up.RELEASE_KEYS.length, 1);
	const k = crypto.createPublicKey({ key: Buffer.from(up.RELEASE_KEYS[0], "base64"), format: "der", type: "spki" });
	assert.equal(k.asymmetricKeyType, "ed25519");
	assert.equal(up.verifyFile(path.join(tmp, "z.zip"), "AAAA", up.RELEASE_KEYS), false, "garbage signatures fail");
});

test("update --latest needs a trusted signature unless allowUnsigned is set", async () => {
	const v = bump(running);
	const zip = Buffer.from("PK not really a zip");
	const sha = crypto.createHash("sha256").update(zip).digest("hex");
	const files = { [`orivel-${v}.zip`]: zip, [`orivel-${v}.zip.sha256`]: sha };
	let gh = github({ version: v, files });
	await assert.rejects(up.installLatest({ policy: policy(), fetchImpl: gh.fetchImpl }), /isn't signed.*publicKeys.*allowUnsigned/s);
	assert.ok(!gh.calls.some((u) => u.endsWith(".zip")), "unsigned zip never fetched");
	// a sha256 from the same release is no substitute; with allowUnsigned the old behaviour returns (and gets as far as unpacking)
	gh = github({ version: v, files });
	await assert.rejects(up.installLatest({ policy: policy({ allowUnsigned: true }), fetchImpl: gh.fetchImpl }), (e) => !/isn't signed/.test(e.message));
	assert.ok(gh.calls.some((u) => u.endsWith(".zip")), "downloaded once allowed");
	// requireSignature still wins over allowUnsigned
	gh = github({ version: v, files });
	await assert.rejects(up.installLatest({ policy: policy({ allowUnsigned: true, requireSignature: true }), fetchImpl: gh.fetchImpl }), /isn't signed/);
});

test("stage: a version with trailing junk or one that isn't the expected version is refused", () => {
	const rel = (version) => {
		const d = fs.mkdtempSync(path.join(tmp, "rel-"));
		fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "orivel-irc", version }));
		return d;
	};
	assert.throws(() => up.stage(rel("9.9.9/../../x")), /not an Orivel release/);
	assert.throws(() => up.stage(rel("9.9.9-evil")), /not an Orivel release/);
	assert.throws(() => up.stage(rel("9.9.9\n")), /not an Orivel release/);
	assert.throws(() => up.stage(rel("1.0.0"), { expectVersion: "9.9.9" }), /1\.0\.0 but 9\.9\.9 was expected/);
});

test("stage: a release that fails leaves no extraction or half-built folder behind", async () => {
	const releases = path.join(process.env.ORIVEL_PREFIX, "releases");
	const leftovers = () => (fs.existsSync(releases) ? fs.readdirSync(releases).filter((n) => n.startsWith(".tmp-") || n.endsWith(".partial")) : []);
	const { execFileSync } = await import("node:child_process");
	// An archive that isn't a release: fails after extraction
	const src = fs.mkdtempSync(path.join(tmp, "src-"));
	fs.mkdirSync(path.join(src, "orivel"));
	fs.writeFileSync(path.join(src, "orivel", "package.json"), JSON.stringify({ name: "something-else", version: "1.0.0" }));
	const tgz = path.join(tmp, "not-orivel.tgz");
	execFileSync("tar", ["-czf", tgz, "-C", src, "orivel"]);
	assert.throws(() => up.stage(tgz), /not an Orivel release/);
	assert.deepEqual(leftovers(), []);
	// A release whose dependencies can't be installed (no lockfile for npm ci): fails after copying to <v>.partial
	const rel = fs.mkdtempSync(path.join(tmp, "rel-"));
	fs.writeFileSync(path.join(rel, "package.json"), JSON.stringify({ name: "orivel-irc", version: "9.9.7" }));
	const kept = path.join(releases, "9.9.7");
	fs.mkdirSync(kept, { recursive: true });
	fs.writeFileSync(path.join(kept, "marker"), "an earlier install of the same version");
	assert.throws(() => up.stage(rel));
	assert.deepEqual(leftovers(), []);
	assert.ok(fs.existsSync(path.join(kept, "marker")), "an existing copy of that version survives a failed install");
	assert.ok(fs.existsSync(path.join(rel, "package.json")), "a local release folder is never touched");
});

test("inbox/done keeps only the newest few processed files", () => {
	const done = fs.mkdtempSync(path.join(tmp, "done-"));
	for (let i = 1; i <= 9; i++) fs.writeFileSync(path.join(done, `${1700000000000 + i}-orivel-1.0.${i}.zip`), "");
	fs.writeFileSync(path.join(done, "README"), "");
	up.pruneDone(done, 3);
	assert.deepEqual(fs.readdirSync(done).sort(), ["1700000000007-orivel-1.0.7.zip", "1700000000008-orivel-1.0.8.zip", "1700000000009-orivel-1.0.9.zip", "README"]);
});

test("installSteps: as root, npm runs as the service user in its own cache and without install scripts", () => {
	const work = "/opt/orivel/releases/1.0.0.partial", cache = "/opt/orivel/releases/1.0.0.npm-x";
	const steps = up.installSteps({ haveClient: false, asRoot: true, serviceUser: "orivel", work, cache });
	assert.deepEqual(steps[0][0], "chown");
	assert.deepEqual(steps[0][1], ["-R", "orivel:", work, cache]);
	const npms = steps.slice(1);
	const pre = ["-u", "orivel", "--", "env", `HOME=${cache}`, `npm_config_cache=${path.join(cache, "npm")}`, "npm"];
	assert.deepEqual(npms.map((s) => s[1][pre.length]), ["ci", "run", "prune"]);
	for (const [cmd, args, o] of npms) {
		assert.equal(cmd, "runuser");
		assert.deepEqual(args.slice(0, pre.length), pre);
		assert.equal(o.cwd, work);
		if (args.includes("ci") || args.includes("prune")) assert.ok(args.includes("--ignore-scripts"));
	}
});

test("installSteps: not root, npm runs directly with --ignore-scripts and no env override", () => {
	for (const o of [{ asRoot: false, serviceUser: "orivel" }, { asRoot: true, serviceUser: undefined }]) {
		const steps = up.installSteps({ haveClient: false, work: "/w", cache: null, ...o });
		assert.equal(steps.length, 3);
		for (const [cmd, args, opt] of steps) {
			assert.equal(cmd, "npm");
			assert.equal(opt.env, undefined);
		}
		assert.ok(steps[0][1].includes("--ignore-scripts") && steps[2][1].includes("--ignore-scripts"));
	}
});

test("installSteps: a release with a prebuilt client only installs production dependencies", () => {
	const [only] = up.installSteps({ haveClient: true, asRoot: false, work: "/w" });
	assert.deepEqual(only[1], ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
	const steps = up.installSteps({ haveClient: true, asRoot: true, serviceUser: "u", work: "/w", cache: "/c" });
	assert.equal(steps.length, 2);
	assert.deepEqual(steps[1][1].slice(0, 8), ["-u", "u", "--", "env", "HOME=/c", `npm_config_cache=${path.join("/c", "npm")}`, "npm", "ci"]);
});

test("npm lockfile: only fsevents has an install script, so --ignore-scripts is safe for the build", () => {
	const lock = JSON.parse(fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
	const scripted = Object.entries(lock.packages).filter(([, p]) => p.hasInstallScript).map(([k]) => k);
	assert.deepEqual(scripted, ["node_modules/fsevents"]);
});

test("orivel update accepts every option the help, the notices and the shipped units use", async () => {
	const { spawnSync } = await import("node:child_process");
	const cli = new URL("../bin/orivel.js", import.meta.url).pathname;
	const units = fs.readdirSync(new URL("../deploy/", import.meta.url)).filter((f) => f.endsWith(".service"));
	const cmds = [["update", "--latest"], ["update", "--check"], ["update", "--inbox"]];
	for (const u of units) {
		const m = /^ExecStart=\S*\/orivel (update[^\n]*)$/m.exec(fs.readFileSync(new URL("../deploy/" + u, import.meta.url), "utf8"));
		if (m) cmds.push(m[1].split(/\s+/));
	}
	assert.ok(cmds.some((c) => c.includes("--timer")), "the check unit's command is covered");
	for (const c of cmds) {
		const r = spawnSync(process.execPath, [cli, ...c], { encoding: "utf8", env: { ...process.env, ORIVEL_HOME: path.join(tmp, "cli-home") } });
		assert.doesNotMatch(r.stderr + r.stdout, /Unknown option/, `orivel ${c.join(" ")}`);
	}
});

test("stage: a signature from the official release key is accepted with no publicKeys, but only while releaseRepo is the official one", () => {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const der = publicKey.export({ type: "spki", format: "der" }).toString("base64");
	const zip = path.join(tmp, "manual.zip");
	fs.writeFileSync(zip, "not really a zip");
	fs.writeFileSync(zip + ".sig", crypto.sign(null, fs.readFileSync(zip), privateKey).toString("base64"));
	const policy = (x = {}) => ({ ...up.DEFAULT_POLICY, publicKeys: [], ...x });
	up.RELEASE_KEYS.push(der); // stands in for the official key, whose private half isn't in the tests
	try {
		// signature accepted: it then fails later, because the file isn't a real archive
		assert.throws(() => up.stage(zip, { policy: policy() }), (e) => !/publicKeys|BAD SIGNATURE/.test(e.message));
		assert.throws(() => up.stage(zip, { policy: policy({ releaseRepo: "someone/else" }) }), /no publicKeys are configured/);
		fs.writeFileSync(zip + ".sig", crypto.sign(null, Buffer.from("other"), privateKey).toString("base64"));
		assert.throws(() => up.stage(zip, { policy: policy() }), /BAD SIGNATURE/);
	} finally {
		up.RELEASE_KEYS.pop();
	}
});

test("update --dry-run leaves the releases as they were: no copy for rollback to pick, an older copy untouched", async () => {
	const releases = path.join(process.env.ORIVEL_PREFIX, "releases");
	const link = path.join(process.env.ORIVEL_PREFIX, "current");
	const release = (dir, version) => {
		fs.mkdirSync(path.join(dir, "client", "dist"), { recursive: true });
		fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
		fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "orivel-irc", version }));
		fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
		fs.writeFileSync(path.join(dir, "client", "dist", "index.html"), "");
		fs.writeFileSync(path.join(dir, "bin", "orivel.js"), 'console.log(JSON.stringify({ ok: true }));\n'); // the pre-flight
		return dir;
	};
	// Running 9.8.2 (dependencies reused from it, so no npm); 9.8.1 kept for rollback
	const cur = release(path.join(releases, "9.8.2"), "9.8.2");
	fs.mkdirSync(path.join(cur, "node_modules"));
	release(path.join(releases, "9.8.1"), "9.8.1");
	fs.writeFileSync(path.join(releases, "9.8.1", "marker"), "the copy rollback goes back to");
	fs.symlinkSync(cur, link);
	const before = fs.readdirSync(releases).sort();
	try {
		for (const v of ["9.8.2", "9.8.1", "9.8.3"]) {
			let seen = null;
			const r = await up.tryRelease(release(fs.mkdtempSync(path.join(tmp, "rel-")), v), (dir) => {
				seen = dir;
				assert.ok(fs.existsSync(path.join(dir, "bin", "orivel.js")), "the check sees the staged release");
				return "can be hot-applied";
			});
			assert.deepEqual(r, { version: v, result: "can be hot-applied" });
			assert.ok(path.basename(seen).startsWith("."), "staged under a name prune and rollback skip");
			assert.deepEqual(fs.readdirSync(releases).sort(), before, `nothing left after a dry run of ${v}`);
		}
		assert.ok(fs.existsSync(path.join(releases, "9.8.1", "marker")), "the existing 9.8.1 wasn't replaced");
		// A check that fails cleans up too
		await assert.rejects(up.tryRelease(release(fs.mkdtempSync(path.join(tmp, "rel-")), "9.8.3"), () => { throw new Error("socket gone"); }), /socket gone/);
		assert.deepEqual(fs.readdirSync(releases).sort(), before);
	} finally {
		fs.rmSync(link, { force: true });
		for (const v of ["9.8.1", "9.8.2"]) fs.rmSync(path.join(releases, v), { recursive: true, force: true });
	}
});

test("update --latest --dry-run downloads and checks the release but installs nothing", async () => {
	const { execFileSync } = await import("node:child_process");
	const releases = path.join(process.env.ORIVEL_PREFIX, "releases");
	const link = path.join(process.env.ORIVEL_PREFIX, "current");
	const release = (dir, version) => {
		fs.mkdirSync(path.join(dir, "client", "dist"), { recursive: true });
		fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
		fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "orivel-irc", version }));
		fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
		fs.writeFileSync(path.join(dir, "client", "dist", "index.html"), "");
		fs.writeFileSync(path.join(dir, "bin", "orivel.js"), 'console.log(JSON.stringify({ ok: true }));\n');
		return dir;
	};
	const cur = release(path.join(releases, running), running);
	fs.mkdirSync(path.join(cur, "node_modules"));
	fs.rmSync(link, { force: true });
	fs.symlinkSync(cur, link);
	const v = bump(running);
	const src = fs.mkdtempSync(path.join(tmp, "zipsrc-"));
	release(path.join(src, "orivel"), v);
	const zipFile = path.join(tmp, `orivel-${v}.zip`);
	execFileSync("python3", ["-I", "-m", "zipfile", "-c", zipFile, "orivel"], { cwd: src });
	const keyFile = path.join(tmp, "latest.key");
	const pub = up.generateKey(keyFile);
	const sig = fs.readFileSync(up.signFile(zipFile, keyFile), "utf8");
	const gh = github({ version: v, files: { [`orivel-${v}.zip`]: fs.readFileSync(zipFile), [`orivel-${v}.zip.sig`]: sig } });
	const before = fs.readdirSync(releases).sort();
	try {
		let seen = null;
		const r = await up.installLatest({ policy: policy({ publicKeys: [pub] }), fetchImpl: gh.fetchImpl, check: (dir) => {
			seen = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
			return "can be hot-applied";
		} });
		assert.equal(seen, v, "the check saw the downloaded release");
		assert.deepEqual(r, { version: v, result: "can be hot-applied" });
		assert.equal(fs.realpathSync(link), fs.realpathSync(cur), "still running the old release");
		assert.deepEqual(fs.readdirSync(releases).sort(), before, "nothing left in releases");
		// a bad signature is still refused before any check runs
		const bad = github({ version: v, files: { [`orivel-${v}.zip`]: Buffer.concat([fs.readFileSync(zipFile), Buffer.from("x")]), [`orivel-${v}.zip.sig`]: sig } });
		await assert.rejects(up.installLatest({ policy: policy({ publicKeys: [pub] }), fetchImpl: bad.fetchImpl, check: () => assert.fail("check ran") }), /BAD SIGNATURE/);
		assert.deepEqual(fs.readdirSync(releases).sort(), before);
	} finally {
		fs.rmSync(link, { force: true });
		fs.rmSync(cur, { recursive: true, force: true });
	}
});
