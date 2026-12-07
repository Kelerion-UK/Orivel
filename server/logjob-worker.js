// Runs a text-log rebuild/merge off the main thread (see OrivelServer.runLogJob).
import { parentPort, workerData } from "node:worker_threads";
import { exportLogs, mergeLogFolders } from "./export.js";

const lines = [];
const log = (...a) => lines.push(a.join(" "));
try {
	const o = workerData;
	let result;
	if (o.kind === "export") {
		result = [];
		for (const user of o.users) result.push({ user, ...exportLogs({ ...o.opts, user, log, privs: { asReader: (fn) => fn(), start() {} } }) });
	} else if (o.kind === "merge") {
		result = mergeLogFolders({ ...o.opts, log });
	}
	parentPort.postMessage({ ok: true, result, lines });
} catch (e) {
	parentPort.postMessage({ ok: false, error: e.message, lines });
}
