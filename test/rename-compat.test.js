// Installations from before the rename (Lumen → Orivel) keep their names: these must keep working.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { socketPath } from "../server/control.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("bin/lumen.js still runs (older updaters self-test a new release through it)", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-compat-"));
	const out = execFileSync(process.execPath, [path.join(REPO, "bin", "lumen.js"), "selftest", "--json"], { env: { ...process.env, ORIVEL_HOME: home }, encoding: "utf8" });
	assert.equal(JSON.parse(out.trim().split("\n").pop()).ok, true);
});

test("the control socket: the old name while only it exists, else the new one", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-sock-"));
	const saved = [process.env.ORIVEL_SOCKET, process.env.LUMEN_SOCKET];
	delete process.env.ORIVEL_SOCKET;
	delete process.env.LUMEN_SOCKET;
	try {
		assert.equal(path.basename(socketPath(home)), "orivel.sock", "fresh install");
		fs.writeFileSync(path.join(home, "lumen.sock"), "");
		assert.equal(path.basename(socketPath(home)), "lumen.sock", "a server running since before the rename");
		fs.writeFileSync(path.join(home, "orivel.sock"), "");
		assert.equal(path.basename(socketPath(home)), "orivel.sock", "restarted since: the new one");
	} finally {
		[process.env.ORIVEL_SOCKET, process.env.LUMEN_SOCKET] = saved;
		if (saved[0] === undefined) delete process.env.ORIVEL_SOCKET;
		if (saved[1] === undefined) delete process.env.LUMEN_SOCKET;
	}
});

test("LUMEN_* environment variables still set the data directory", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-env-"));
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `import { homeDir } from ${JSON.stringify(path.join(REPO, "server", "index.js"))}; console.log(homeDir());`], {
		env: { ...process.env, ORIVEL_HOME: "", LUMEN_HOME: dir },
		encoding: "utf8",
	});
	assert.equal(out.trim().split("\n").pop(), dir);
});
