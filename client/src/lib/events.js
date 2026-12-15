import { t, tn } from "./i18n.js";
// Join / leave / rename lines: how a run of them is summarised (MessageList).

/** join / left / nick / other: colours an event line by what happened. */
export function evKind(m) {
	return m.type === "join" ? "join" : m.type === "part" || m.type === "quit" ? "left" : m.type === "nick" ? "nick" : "other";
}

/**
 * A run of joins/leaves/renames as segments: [{ kind, icon, nicks (up to 4 by name), more, verb }].
 * Everyone in the expanded list is in the summary too: someone who joined and left again within the run
 * (or left and came back) gets a segment of their own rather than disappearing.
 */
export function summaryParts(msgs) {
	const first = new Map(); // nick → its first event in the run ("join" or "left")
	const last = new Map();
	const renamed = [];
	for (const m of msgs) {
		const n = m.nick;
		const k = m.type === "join" ? "join" : m.type === "part" || m.type === "quit" ? "left" : null;
		if (k) {
			if (!first.has(n)) first.set(n, k);
			last.set(n, k);
		} else if (m.type === "nick") renamed.push(m);
	}
	const joined = [], left = [], bounced = [], returned = [];
	for (const [n, f] of first) {
		const l = last.get(n);
		if (f === "join" && l === "join") joined.push(n);
		else if (f === "left" && l === "left") left.push(n);
		else if (f === "join") bounced.push(n);
		else returned.push(n);
	}
	const seg = (kind, icon, a, verb) => {
		const shown = a.length <= 4 ? a : a.slice(0, 3); // never "and 1 more": just name them
		return a.length ? [{ kind, icon, nicks: shown, more: a.length - shown.length, verb }] : [];
	};
	const out = [...seg("join", "→", joined, t("joined")), ...seg("left", "←", left, t("left")), ...seg("other", "⇄", bounced, t("joined and left again")), ...seg("back", "⇄", returned, t("left and came back"))];
	if (renamed.length) out.push({ kind: "nick", icon: "✎", nicks: [], more: 0, verb: renamed.length === 1 ? t("{nick} is now {newnick}", { nick: renamed[0].nick, newnick: renamed[0].text }) : tn(renamed.length, "{n} nick change", "{n} nick changes") });
	return out;
}

/** A quit/part reason worth showing: UnrealIRCd sends "Quit: " (prefix, no text) when the user gave none. */
export function leaveReason(text) {
	const t = String(text || "").trim();
	return /^quit:?$/i.test(t) ? "" : t;
}
