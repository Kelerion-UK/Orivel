// A tiny scripted IRCv3 server used by the tests (not a real ircd).
import net from "node:net";
import { parse, serialize } from "../server/irc/parser.js";

export const CAPS =
	"account-notify account-tag away-notify batch cap-notify chghost echo-message extended-join invite-notify " +
	"labeled-response message-tags multi-prefix server-time setname userhost-in-names sasl=PLAIN,EXTERNAL " +
	"draft/chathistory draft/read-marker draft/message-redaction draft/multiline=max-bytes=4096,max-lines=24 " +
	"draft/channel-rename draft/metadata-2=before-connect,max-subs=50,max-keys=20 draft/account-registration=before-connect " +
	"sts=duration=300";

export class MockIrcd {
	/** `opts.caps`: the CAP LS line to offer instead of CAPS (e.g. another IRCd's set). */
	constructor(opts = {}) {
		this.caps = opts.caps || CAPS;
		this.clients = new Set();
		this.received = [];
		this.handlers = [];
		this.server = net.createServer((sock) => this.onClient(sock));
	}
	listen() {
		return new Promise((r) => this.server.listen(0, "127.0.0.1", () => r(this.server.address().port)));
	}
	close() {
		for (const c of this.clients) c.destroy();
		return new Promise((r) => this.server.close(r));
	}
	/** Wait for a client line matching a predicate. */
	waitFor(pred, timeout = 2000) {
		const found = this.received.find(pred);
		if (found) return Promise.resolve(found);
		return new Promise((resolve, reject) => {
			const t = setTimeout(() => reject(new Error("timeout waiting for client line")), timeout);
			this.handlers.push((m) => {
				if (pred(m)) {
					clearTimeout(t);
					resolve(m);
					return true;
				}
				return false;
			});
		});
	}
	send(line) {
		for (const c of this.clients) c.write(line + "\r\n");
	}
	onClient(sock) {
		this.clients.add(sock);
		this.sock = sock;
		let buf = "";
		const state = { nick: null, caps: new Set() };
		(this.states ||= new Map()).set(sock, state);
		sock.on("data", (d) => {
			buf += d.toString();
			let i;
			while ((i = buf.indexOf("\n")) !== -1) {
				const line = buf.slice(0, i).replace(/\r$/, "");
				buf = buf.slice(i + 1);
				const m = parse(line);
				m.raw = line;
				m.at = Date.now();
				this.received.push(m);
				this.handlers = this.handlers.filter((h) => !h(m));
				this.auto(sock, m, state);
			}
		});
		sock.on("close", () => this.clients.delete(sock));
	}
	auto(sock, m, state) {
		const w = (l) => sock.write(l + "\r\n");
		const S = ":mock.server";
		// Optional: pass PRIVMSG/TAGMSG between connected clients (nick → that client, #chan → everyone else),
		// keeping client-only (+) tags, like a real server would.
		if (this.relay && (m.command === "PRIVMSG" || m.command === "TAGMSG") && state.nick) {
			const tags = Object.entries(m.tags || {}).filter(([k]) => k.startsWith("+")).map(([k, v]) => (v === true || v === "" ? k : `${k}=${v}`));
			if (m.command === "PRIVMSG") tags.push(`msgid=mock${Math.random().toString(36).slice(2, 14)}`, `time=${new Date().toISOString()}`);
			const line = `${tags.length ? "@" + tags.join(";") + " " : ""}:${state.nick}!u@h ${m.command} ${m.params[0]}${m.command === "PRIVMSG" ? " :" + m.params[1] : ""}`;
			for (const [c, st] of this.states || []) {
				if (c === sock) continue;
				if (m.params[0].startsWith("#") || st.nick?.toLowerCase() === m.params[0].toLowerCase()) c.write(line + "\r\n");
			}
			// echo-message back to the sender (with its label), like a real server
			if (m.command === "PRIVMSG" && state.caps.has("echo-message")) sock.write((m.tags?.label ? line.replace(/^@/, `@label=${m.tags.label};`) : line) + "\r\n");
		}
		switch (m.command) {
			case "CAP":
				if (m.params[0] === "LS") w(`${S} CAP * LS :${this.caps}`);
				if (m.params[0] === "REQ") {
					m.params[1].split(" ").forEach((c) => state.caps.add(c));
					w(`${S} CAP * ACK :${m.params[1]}`);
				}
				break;
			case "NICK":
				state.nick = m.params[0];
				break;
			case "AUTHENTICATE":
				if (m.params[0] === "PLAIN") w("AUTHENTICATE +");
				else {
					const [, user, pass] = Buffer.from(m.params[0], "base64").toString().split("\0");
					if (pass === "hunter2") {
						w(`${S} 900 ${state.nick} ${state.nick}!u@h ${user} :You are now logged in as ${user}`);
						w(`${S} 903 ${state.nick} :SASL authentication successful`);
					} else w(`${S} 904 ${state.nick} :SASL authentication failed`);
				}
				break;
			case "USER":
				break;
		}
		if (m.command === "CAP" && m.params[0] === "END") {
			w(`${S} 001 ${state.nick} :Welcome to the mock network`);
			w(`${S} 005 ${state.nick} CASEMAPPING=${this.casemapping || "rfc1459"} CHANTYPES=# PREFIX=${this.prefix || "(ov)@+"} CHANMODES=b,k,l,imnst MONITOR=100 WHOX BOT=B CHATHISTORY=100${this.networkName ? " NETWORK=" + this.networkName : ""} :are supported`);
			w(`${S} 376 ${state.nick} :End of MOTD`);
		}
	}
}

export { serialize };
