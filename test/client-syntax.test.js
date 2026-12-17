// Every client script must at least parse: tests that read the source as text don't run it, and a duplicate
// declaration in store.js once passed them while the build failed (1.5.103).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.join(import.meta.dirname, "../client/src");
const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => path.join(root, f));

test("client .js files parse", () => {
	for (const f of files) {
		const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
		assert.equal(r.status, 0, `${path.relative(root, f)}: ${r.stderr.split("\n").slice(0, 5).join("\n")}`);
	}
});
