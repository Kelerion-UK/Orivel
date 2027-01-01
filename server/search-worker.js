// Runs one search-index query off the main thread (see MessageStore.searchIndex): the full-text index works out
// a word's whole match list before giving the first row, up to seconds for "th" in a history of millions.
// Its own read-only connection; rows are posted as they're found, so a search cut short keeps what it had.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(workerData.file, { readOnly: true });
try {
	for (const row of db.prepare(workerData.sql).iterate(...workerData.params)) parentPort.postMessage({ row: { ...row } });
	parentPort.postMessage({ done: true });
} finally {
	db.close();
}
