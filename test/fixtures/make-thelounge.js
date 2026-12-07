// Builds a realistic fake The Lounge home (users/, logs/<user>/…, logs/<user>.sqlite3) for tests.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loungeFolderName } from "../../server/importers/thelounge.js";

export const LIBERA = { uuid: "5c6c0a1e-2f4b-4b8e-9d55-1a2b3c4d5e6f", name: "Libera.Chat", host: "irc.libera.chat", port: 6697, tls: true, nick: "alice", username: "alice", realname: "Alice", sasl: "plain", saslAccount: "alice", saslPassword: "s3cret", commands: ["/msg NickServ identify x"], ignoreList: [{ hostmask: "spammer!*@*" }], channels: [{ name: "#orivel", muted: false }, { name: "#Ops[test]", muted: true }, { name: "Alice", type: "query" }] };
export const HOME_NET = { uuid: "9f8e7d6c-5b4a-4321-8765-0fedcba98765", name: "My Home Net", host: "irc.home.example", port: 6667, tls: false, nick: "Alice", channels: [{ name: "#home" }] };

export function makeLounge(root) {
	fs.mkdirSync(path.join(root, "users"), { recursive: true });
	fs.writeFileSync(path.join(root, "users", "alice.json"), JSON.stringify({ password: "x", log: true, networks: [LIBERA, HOME_NET] }, null, 2));
	const logs = path.join(root, "logs", "alice");
	const lib = path.join(logs, loungeFolderName(LIBERA));
	const home = path.join(logs, loungeFolderName(HOME_NET));
	fs.mkdirSync(lib, { recursive: true });
	fs.mkdirSync(home, { recursive: true });
	const t = (min) => new Date(Date.UTC(2026, 5, 1, 12, min, 0, 0)).toISOString();

	fs.writeFileSync(
		path.join(lib, "#orivel.log"),
		[
			`[${t(0)}] *** alice (~alice@user/alice) joined`,
			`[${t(1)}] <@bob> hello everyone`,
			`[${t(2)}] <alice> hi bob, how's it going?`,
			`[${t(3)}] * +bob waves`,
			`[${t(4)}] <bob> alice: check this out`,
			`[${t(4)}] | it's a multiline message`,
			`[${t(4)}] | with three lines`,
			`[${t(5)}] -ChanServ- [#orivel] Welcome!`,
			`[${t(6)}] *** dave (~d@host.example) left (bye)`,
			`[${t(7)}] *** eve (eve@listening.post) quit (Ping timeout: 240 seconds)`,
			`[${t(8)}] *** mallory was kicked by bob (spam)`,
			`[${t(9)}] *** bob set mode +o alice`,
			`[${t(10)}] *** bob changed nick to robert`,
			`[${t(11)}] *** robert changed topic to 'New topic: Orivel 1.0'`,
			`[${t(12)}] *** robert changed host to 'rob@new.host'`,
			`garbage line without timestamp gets appended to previous`,
			`[${t(13)}] <robert> last text-only message`,
		].join("\n") + "\n",
	);
	fs.writeFileSync(path.join(lib, "alice.log"), [`[${t(20)}] <Alice> hey alice`, `[${t(21)}] <alice> hey Alice!`].join("\n") + "\n");
	fs.writeFileSync(path.join(lib, "#ops[test].log"), `[${t(30)}] <op> secret ops chatter\n`);
	fs.writeFileSync(path.join(lib, "libera.chat.log"), `[${t(40)}] -NickServ- You are now identified for alice.\n`);
	fs.writeFileSync(path.join(home, "#home.log"), `[${t(50)}] <mum> dinner's ready\n`);
	// A network that's no longer in the config (deleted in The Lounge)
	fs.mkdirSync(path.join(logs, "oldnet-1234abcd"), { recursive: true });
	fs.writeFileSync(path.join(logs, "oldnet-1234abcd", "#gone.log"), `[2015-03-04 05:06:07] <ghost> legacy timestamp format\n`);

	// SQLite store: overlaps some text-log lines and has extra ones (with msgids)
	const db = new DatabaseSync(path.join(root, "logs", "alice.sqlite3"));
	db.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, network TEXT, channel TEXT, time INTEGER, type TEXT, msg TEXT, msgid TEXT)");
	const ins = db.prepare("INSERT INTO messages(network, channel, time, type, msg, msgid) VALUES(?,?,?,?,?,?)");
	const ms = (min, sec = 0) => Date.UTC(2026, 5, 1, 12, min, sec, 0);
	// duplicates of text lines (should merge)
	ins.run(LIBERA.uuid, "#orivel", ms(1), "message", JSON.stringify({ from: { mode: "@", nick: "bob" }, text: "hello everyone" }), "msgid-hello");
	ins.run(LIBERA.uuid, "#orivel", ms(2), "message", JSON.stringify({ from: { mode: "", nick: "alice" }, text: "hi bob, how's it going?", self: true }), null);
	// only in sqlite
	ins.run(LIBERA.uuid, "#orivel", ms(14, 30), "message", JSON.stringify({ from: { mode: "", nick: "robert" }, text: "sqlite-only, mentions alice", highlight: true }), "msgid-sq1");
	ins.run(LIBERA.uuid, "#ops[test]", ms(29), "message", JSON.stringify({ from: { mode: "@", nick: "op" }, text: "earlier ops message" }), null);
	ins.run(LIBERA.uuid, "#orivel", ms(15), "whois", JSON.stringify({ text: "ignored type" }), null);
	ins.run(LIBERA.uuid, "#orivel", ms(16), "kick", JSON.stringify({ from: { nick: "robert" }, target: { nick: "trudy" }, text: "bye" }), null);
	db.close();
	return { logs };
}
