#!/usr/bin/env node
// `npm test`: run the suite with its own temporary directory, removed afterwards (pass or fail).
// Tests make throwaway homes, databases and Lounge imports with fs.mkdtemp(os.tmpdir()…); without
// this they piled up (some are 20 MB each) and filled /tmp on machines that run the suite daily.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-tests-"));
const env = { ...process.env, TMPDIR: root, TMP: root, TEMP: root, ORIVEL_ALLOW_PRIVATE_SERVERS: "1" }; // os.tmpdir() reads these; the tests connect to local mock IRC servers
const files = fs.readdirSync("test").filter((f) => f.endsWith(".test.js")).map((f) => path.join("test", f));
// An installation's own tests, next to its private add-ons (a folder that isn't published), when there is one
for (const dir of ["ops/tests"]) if (fs.existsSync(dir)) files.push(...fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).map((f) => path.join(dir, f)));
const r = spawnSync(process.execPath, ["--test", "--no-warnings", ...process.argv.slice(2), ...files], { stdio: "inherit", env });
fs.rmSync(root, { recursive: true, force: true });
process.exit(r.status ?? 1);
