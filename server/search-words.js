// Words with a hyphen after their first letter: the full-text index keeps "G-Line" as two words ("g", "line"),
// so "gline" alone never found it. Either spelling finds both.
const ALONE = "aiosydtm"; // letters that stand alone in ordinary text ("a way", "that's how"): "away" isn't "a-way"
const DASH = "[-\u2010\u2011\u2013]";

/** [first letter, rest] of a word that is also written with a hyphen there ("gline", "g-line"), or null. */
export function hyphenParts(word) {
	const m = /^(\p{L})(-?)([\p{L}\p{N}]{3,})$/u.exec(word);
	return m && (m[2] || !ALONE.includes(m[1])) ? [m[1], m[3]] : null;
}

const quote = (w) => '"' + w.replace(/"/g, '""') + '"*';

/** The FTS5 query for these (folded) words: all of them, each as the start of a word, in either spelling. */
export function ftsQuery(words) {
	const split = words.map(hyphenParts);
	if (!split.some(Boolean)) return words.map(quote).join(" ");
	return words
		.filter((w) => /[\p{L}\p{N}]/u.test(w)) // nothing to look up: an explicit AND with it finds nothing
		.map((w) => {
			const p = hyphenParts(w);
			return p ? `(${quote(p[0] + p[1])} OR ${quote(p[0] + " " + p[1])})` : quote(w);
		})
		.join(" AND ");
}

/** Does folded text contain this word, in either spelling? (History without an index.) */
export function includesWord(text, word) {
	if (text.includes(word)) return true;
	const p = hyphenParts(word);
	return !!p && (text.includes(p[0] + p[1]) || new RegExp(p[0] + DASH + p[1], "u").test(text));
}

/** The index can't tell "k-now" from "k now": true if that is all this folded text has for one of the words. */
export function onlyApart(text, words) {
	return words.some((w) => {
		const p = hyphenParts(w);
		return !!p && !includesWord(text, w) && new RegExp(`(?<![\\p{L}\\p{N}])${p[0]}[^\\p{L}\\p{N}]+${p[1]}`, "u").test(text);
	});
}
