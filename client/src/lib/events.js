import { t, tn } from "./i18n.js";
// Join / leave / rename lines: how a run of them is summarised (MessageList).

/** join / left / nick / other: colours an event line by what happened. */
export function evKind(m) {
	return m.type === "join" ? "join" : m.type === "part" || m.type === "quit" ? "left" : m.type === "nick" ? "nick" : "other";
}

/**
 * A run of joins/leaves/renames as segments: [{ kind, icon, nicks (up to 4 by name), more, verb }].
 * Someone who joined and left again (or the reverse) within the run cancels out, as before.
 */
export function summaryParts(msgs) {
	const joined = new Set();
	const left = new Set();
	const renamed = [];
	for (const m of msgs) {
		const n = m.nick;
		if (m.type === "join") {
			if (left.has(n)) left.delete(n);
			else joined.add(n);
		} else if (m.type === "part" || m.type === "quit") {
			if (joined.has(n)) joined.delete(n);
			else left.add(n);
		} else if (m.type === "nick") renamed.push(m);
	}
	const seg = (kind, icon, set, verb) => {
		const a = [...set];
		const shown = a.length <= 4 ? a : a.slice(0, 3); // never "and 1 more": just name them
		return a.length ? [{ kind, icon, nicks: shown, more: a.length - shown.length, verb }] : [];
	};
	const out = [...seg("join", "→", joined, t("joined")), ...seg("left", "←", left, t("left"))];
	if (renamed.length) out.push({ kind: "nick", icon: "✎", nicks: [], more: 0, verb: renamed.length === 1 ? t("{nick} is now {newnick}", { nick: renamed[0].nick, newnick: renamed[0].text }) : tn(renamed.length, "{n} nick change", "{n} nick changes") });
	if (!out.length) out.push({ kind: "other", icon: "⇄", nicks: [], more: 0, verb: t("joined and left again") });
	return out;
}

/** A quit/part reason worth showing: UnrealIRCd sends "Quit: " (prefix, no text) when the user gave none. */
export function leaveReason(text) {
	const t = String(text || "").trim();
	return /^quit:?$/i.test(t) ? "" : t;
}
