// Glob matching ("*" any run, "?" one character) without RegExp backtracking: a RegExp built from
// "*a*a*a…" can take minutes on a crafted string. Node-free, because the browser loads it via highlight.js.

/** Does `str` match the glob `p` (already lower-cased if wanted)? "?" is a wildcard only when anyChar. */
export function globTest(p, str, anyChar = true) {
	let i = 0, j = 0, star = -1, mark = 0;
	while (i < str.length) {
		if (j < p.length && p[j] !== "*" && ((anyChar && p[j] === "?") || p[j] === str[i])) (i++, j++);
		else if (j < p.length && p[j] === "*") (star = j++), (mark = i);
		else if (star !== -1) (j = star + 1), (i = ++mark);
		else return false;
	}
	while (j < p.length && p[j] === "*") j++;
	return j === p.length;
}

/** A case-insensitive glob as an object with .test(), like a RegExp. */
export function globToRegExp(glob) {
	const p = String(glob).toLowerCase().replace(/\*+/g, "*");
	return { source: p, test: (v) => globTest(p, String(v ?? "").toLowerCase()) };
}
