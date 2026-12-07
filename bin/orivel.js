#!/usr/bin/env node
// Orivel launcher. With the release layout (/opt/orivel/current -> releases/<version>) it runs the
// current release, so the launcher itself never needs replacing; inside a release folder (or a
// plain checkout) it runs the code next to it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Hide Node's "SQLite is experimental" notice (node:sqlite is stable enough for Orivel's use)
// before anything loads it, while still printing every other warning.
process.removeAllListeners("warning");
process.on("warning", (w) => {
	if (w.name === "ExperimentalWarning" && /SQLite/i.test(w.message)) return;
	console.warn(`${w.name}: ${w.message}`);
});

const prefix = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let code = (process.env.ORIVEL_CODE || process.env.LUMEN_CODE) || prefix;
const current = path.join(prefix, "current");
if (!(process.env.ORIVEL_CODE || process.env.LUMEN_CODE) && fs.existsSync(path.join(current, "server", "cli.js"))) {
	code = fs.realpathSync(current);
	process.env.ORIVEL_PREFIX ||= process.env.LUMEN_PREFIX || prefix;
}
await import(pathToFileURL(path.join(code, "server", "cli.js")).href);
