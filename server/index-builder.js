// Builds one search index in a process of its own (see MessageStore.indexNext), so the server carries on meanwhile.
// A process rather than a thread: SQLite can't be interrupted inside CREATE INDEX from Node, but a killed process
// lets go of the database at once, and what it had written is ignored.
// Arguments: the database file, the SQL. Exit code 0 when the index is there.
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

try {
	os.setPriority(19); // everything else on the machine goes first
} catch {}
const [file, sql] = process.argv.slice(2);
const db = new DatabaseSync(file);
db.exec("PRAGMA busy_timeout = 60000; PRAGMA synchronous = NORMAL;");
db.exec("BEGIN IMMEDIATE");
db.exec(sql);
db.exec("COMMIT");
// Copy the new index from the write-ahead log into the database here. Left behind (someone was reading just then),
// the server's own next write would do it, holding everything up.
const checkpoint = db.prepare("PRAGMA wal_checkpoint(PASSIVE)");
for (let i = 0; i < 60; i++) {
	const r = checkpoint.get();
	if (!r.busy && r.log === r.checkpointed) break;
	await new Promise((done) => setTimeout(done, 500));
}
db.close();
