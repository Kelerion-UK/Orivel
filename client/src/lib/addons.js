// Optional add-ons for one installation, in client/src/private/*.js. That folder isn't part of the published
// code: without it the list below is empty and nothing changes.
//
// An add-on may export:
//   nicksInText({ text, sender, bufferName }) -> the nicks in a message line that should get a nick menu
//     (text is the line without IRC formatting; sender is who sent the line)
//   menuExtra -> { label, items: [{ id, label, icon, template }] }: a section shown at the top of that menu
//     (templates are commands, as in Settings -> Right-click menus, e.g. "/whois {nick}")

let found = [];
try {
	found = Object.values(import.meta.glob("../private/*.js", { eager: true }));
} catch {} // not built by Vite (e.g. the tests): no add-ons

export const addons = found;

/** The nicks add-ons mark in this line: [{ nick, extra }], each nick once, in the order given. */
export function addonNicks(ctx, list = addons) {
	const out = [];
	const seen = new Set();
	for (const a of list) {
		if (typeof a.nicksInText !== "function") continue;
		let nicks = [];
		try {
			nicks = a.nicksInText(ctx) || [];
		} catch {
			continue; // a broken add-on mustn't break the chat
		}
		for (const nick of nicks) {
			const n = String(nick || "");
			if (!n || n.length > 64 || seen.has(n.toLowerCase())) continue;
			seen.add(n.toLowerCase());
			out.push({ nick: n, extra: a.menuExtra || null });
		}
	}
	return out;
}

/**
 * Split text segments so each add-on nick becomes its own "addon-nick" segment (first appearance of each, as a
 * whole word: not inside a longer nick).
 */
export function withAddonNicks(segs, marks) {
	if (!marks.length) return segs;
	let out = segs;
	for (const { nick, extra } of marks) {
		const next = [];
		let done = false;
		for (const s of out) {
			if (done || s.type !== "text") {
				next.push(s);
				continue;
			}
			const i = findWord(s.text, nick);
			if (i < 0) {
				next.push(s);
				continue;
			}
			if (i > 0) next.push({ ...s, text: s.text.slice(0, i) });
			next.push({ ...s, type: "addon-nick", text: s.text.slice(i, i + nick.length), extra });
			if (i + nick.length < s.text.length) next.push({ ...s, text: s.text.slice(i + nick.length) });
			done = true;
		}
		out = next;
	}
	return out;
}

const NICKCHAR = /[\w\-[\]\\`^{}|]/;
function findWord(text, word) {
	let from = 0;
	for (;;) {
		const i = text.indexOf(word, from);
		if (i < 0) return -1;
		const before = i > 0 ? text[i - 1] : "";
		const after = text[i + word.length] || "";
		if (!(before && NICKCHAR.test(before)) && !(after && NICKCHAR.test(after))) return i;
		from = i + 1;
	}
}
