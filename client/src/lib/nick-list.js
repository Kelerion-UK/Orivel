// Nicks offered in the message box: by Tab, after an @, and by the @ button on phones.

/** Most a list shows when it's for scrolling through; past it, a letter or two narrows it down. */
const ALL_MAX = 300;

/**
 * Nicks (case-folded) starting with `q`, whoever spoke last first. `spoke`: who said something, newest first;
 * `dm`: the other person's nick in a direct message. `all`: the whole channel, the rest in alphabetical order,
 * rather than the best few. Each nick once, and never your own.
 */
export function matchNicks({ q, members, spoke, me, dm = null, all = false }) {
	const here = new Set(members);
	const rest = all ? [...members].sort() : members;
	return [...new Set([...spoke.filter((k) => here.has(k) || dm), ...rest, ...(dm ? [dm] : [])])].filter((k) => k.startsWith(q) && k !== me).slice(0, all ? ALL_MAX : 8);
}

/**
 * Where the @ button puts its @: before the start of a nick being typed (`isNick`), otherwise at the cursor,
 * after a space if there's a word right before it. Returns the new text, the cursor and where the @ is.
 */
export function openNickAt(text, pos, isNick) {
	const word = /(\S*)$/.exec(text.slice(0, pos))[1];
	const start = pos - word.length;
	if (word.startsWith("@")) return { text, pos, at: null }; // typed by hand: just the list
	if (word && isNick(word)) return { text: text.slice(0, start) + "@" + text.slice(start), pos: pos + 1, at: start };
	const put = word ? " @" : "@";
	return { text: text.slice(0, pos) + put + text.slice(pos), pos: pos + put.length, at: pos + put.length - 1 };
}

/**
 * A message about to be sent with the button's @ (at `at`) still in it: nobody was chosen from the list. The @ goes
 * if the nick was typed out by hand (`isNick`) or nothing was typed after it; "@home" and the like stay as written.
 */
export function dropButtonAt(text, at, isNick) {
	if (at === null || text[at] !== "@" || (at > 0 && !/\s/.test(text[at - 1]))) return text;
	const word = /^[^\s:,]*/.exec(text.slice(at + 1))[0];
	return !word || isNick(word) || isNick(word.replace(/[.!?]+$/, "")) ? text.slice(0, at) + text.slice(at + 1) : text;
}
