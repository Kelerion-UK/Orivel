// IRC message parsing / serialisation with full IRCv3 message-tags support.
// https://modern.ircdocs.horse/#message-format  https://ircv3.net/specs/extensions/message-tags

const TAG_UNESCAPE = { ":": ";", s: " ", "\\": "\\", r: "\r", n: "\n" };

export function unescapeTag(value) {
	let out = "";
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === "\\") {
			const next = value[++i];
			if (next === undefined) break; // trailing backslash is dropped
			out += TAG_UNESCAPE[next] ?? next;
		} else {
			out += c;
		}
	}
	return out;
}

export function escapeTag(value) {
	return String(value).replace(/[\\; \r\n]/g, (c) =>
		c === "\\" ? "\\\\" : c === ";" ? "\\:" : c === " " ? "\\s" : c === "\r" ? "\\r" : "\\n",
	);
}

/**
 * @typedef {{ tags: Record<string,string>, prefix: string|null, nick: string|null,
 *   user: string|null, host: string|null, command: string, params: string[] }} IrcMessage
 */

/** @returns {IrcMessage|null} */
export function parse(line) {
	if (!line) return null;
	let pos = 0;
	const tags = Object.create(null); // tag names come from the server: no prototype to collide with ("__proto__", "constructor")
	if (line[0] === "@") {
		const end = line.indexOf(" ");
		if (end === -1) return null;
		for (const part of line.slice(1, end).split(";")) {
			if (!part) continue;
			const eq = part.indexOf("=");
			if (eq === -1) tags[part] = "";
			else tags[part.slice(0, eq)] = unescapeTag(part.slice(eq + 1));
		}
		pos = end + 1;
		while (line[pos] === " ") pos++;
	}
	let prefix = null;
	if (line[pos] === ":") {
		const end = line.indexOf(" ", pos);
		if (end === -1) return null;
		prefix = line.slice(pos + 1, end);
		pos = end + 1;
		while (line[pos] === " ") pos++;
	}
	const params = [];
	let command = null;
	while (pos < line.length) {
		if (line[pos] === ":" && command !== null) {
			params.push(line.slice(pos + 1));
			break;
		}
		let end = line.indexOf(" ", pos);
		if (end === -1) end = line.length;
		const token = line.slice(pos, end);
		if (command === null) command = token.toUpperCase();
		else params.push(token);
		pos = end + 1;
		while (line[pos] === " ") pos++;
	}
	if (!command) return null;
	const { nick, user, host } = parsePrefix(prefix);
	return { tags, prefix, nick, user, host, command, params };
}

export function parsePrefix(prefix) {
	if (!prefix) return { nick: null, user: null, host: null };
	const bang = prefix.indexOf("!");
	const at = prefix.indexOf("@");
	if (bang === -1 && at === -1) return { nick: prefix, user: null, host: null };
	const nickEnd = bang !== -1 ? bang : at;
	return {
		nick: prefix.slice(0, nickEnd),
		user: bang !== -1 ? prefix.slice(bang + 1, at !== -1 && at > bang ? at : undefined) : null,
		host: at !== -1 ? prefix.slice(at + 1) : null,
	};
}

/** Build a raw line. The last param is sent as trailing when needed. */
export function serialize(command, params = [], tags = null) {
	let out = "";
	if (tags) {
		const parts = Object.entries(tags)
			.filter(([, v]) => v !== undefined && v !== null)
			.filter(([k]) => /^\+?[A-Za-z0-9./_-]+$/.test(k))
			.map(([k, v]) => (v === "" || v === true ? k : `${k}=${escapeTag(v)}`));
		if (parts.length) out += "@" + parts.join(";") + " ";
	}
	out += String(command).replace(/[\r\n\0]/g, " ");
	params.forEach((p, i) => {
		p = String(p ?? "").replace(/[\r\n\0]/g, " ");
		const last = i === params.length - 1;
		// A middle parameter can't contain a space or start with ":" (RFC 1459 2.3.1, modern.ircdocs.horse
		// "Parameters"): either would shift the parameters after it. Drop them rather than send a different command.
		if (!last) p = p.replace(/ /g, "").replace(/^:+/, "");
		if (last && (p === "" || p.includes(" ") || p[0] === ":")) out += " :" + p;
		else out += " " + p;
	});
	return out;
}

/** RFC1459 / ascii / strict-rfc1459 case mapping. */
export function makeCasefold(mapping = "rfc1459") {
	if (mapping === "ascii") return (s) => s.toLowerCase();
	const strict = mapping === "strict-rfc1459";
	return (s) => {
		let out = s.toLowerCase();
		out = out.replace(/\[/g, "{").replace(/\]/g, "}").replace(/\\/g, "|");
		if (!strict) out = out.replace(/~/g, "^");
		return out;
	};
}
