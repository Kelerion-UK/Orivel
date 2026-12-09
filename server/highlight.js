// Highlight rules — shared by the server (which marks messages) and the settings page (its "Try it" box),
// so both always agree. Plain JS, no Node or browser APIs.
//
// A rule: { id, pattern, match: "word" | "anywhere" | "regex", caseSensitive, network, channels, enabled }
//   word      whole words only ("kel" matches "hi kel!" but not "kelp"); * is a wildcard ("kel*")
//   anywhere  inside other words too ("deploy" also matches "redeploying")
//   regex     a regular expression, for advanced use
//   network   a network id, or null for all networks
//   channels  "" for everywhere, or a list like "#ops, #help-*" (DMs: the person's nick)

export const MATCH_TYPES = ["word", "anywhere", "regex"];
const MAX_RULES = 100;
const MAX_PATTERN = 200;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD_EDGE_BEFORE = "(?<![\\p{L}\\p{N}_])";
const WORD_EDGE_AFTER = "(?![\\p{L}\\p{N}_])";

/** Patterns that could make the regex engine take forever (nested repetition like (a+)+). */
function looksDangerous(re) {
	return (
		/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/.test(re) || // (a+)+
		/\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*[+*{]/.test(re) || // (a|a)*
		/\\[1-9]/.test(re)
	);
}

/** Try a compiled regex on worst-case-ish inputs; too slow = refuse it (backtracking blow-up). */
function tooSlow(re) {
	const chars = [...new Set(re.source.replace(/\\./g, "").replace(/[^\p{L}\p{N} ]/gu, ""))].slice(0, 8);
	for (const c of chars.length ? chars : ["a"]) {
		const t0 = performance.now();
		re.lastIndex = 0;
		re.test(c.repeat(22) + "\u0001");
		if (performance.now() - t0 > 15) return true;
	}
	re.lastIndex = 0;
	return false;
}

function simpleId() {
	return Math.random().toString(36).slice(2, 10);
}

/** Clean up rules from the browser or an old settings file. */
export function normalizeRules(input) {
	if (!Array.isArray(input)) return [];
	const out = [];
	for (const r of input.slice(0, MAX_RULES)) {
		if (!r) continue;
		const pattern = String(typeof r === "string" ? r : r.pattern || "").trim().slice(0, MAX_PATTERN);
		if (!pattern) continue;
		out.push({
			id: typeof r.id === "string" && r.id ? r.id.slice(0, 20) : simpleId(),
			pattern,
			match: MATCH_TYPES.includes(r.match) ? r.match : "word",
			caseSensitive: !!r.caseSensitive,
			network: typeof r.network === "string" && r.network ? r.network.slice(0, 64) : null,
			channels: String(r.channels || "").slice(0, 300),
			enabled: r.enabled !== false,
		});
	}
	return out;
}

/** Nick masks whose messages never highlight ("*Serv", "*bot", "Kel!*@*.example.com"). */
export function normalizeExceptions(input) {
	if (!Array.isArray(input)) return [];
	return [...new Set(input.map((s) => String(s || "").trim().slice(0, 100)).filter(Boolean))].slice(0, 100);
}

/** Glob ("*", "?") matcher without RegExp backtracking (shared with the browser, so self-contained). */
function globRe(glob) {
	const p = String(glob).toLowerCase().replace(/\*+/g, "*");
	const test = (v) => testRaw(p, String(v ?? "").toLowerCase());
	return { test };
}

/** Glob match ("*" any run; "?" one character when anyChar) without backtracking blow-up. */
function testRaw(p, str, anyChar = true) {
	{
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
}

const isWordChar = (c) => /[\p{L}\p{N}_]/u.test(c);

/**
 * A "*" rule, matched word by word with the linear glob matcher instead of a RegExp (a pattern like
 * a*a*a*b as a RegExp backtracks polynomially on one long word). Same exec()/lastIndex shape as a RegExp.
 * "word": the word (minus surrounding punctuation) must match; "anywhere": the word must contain a match.
 */
function wildcardWords(pattern, caseSensitive, anywhere) {
	const raw = anywhere ? `*${pattern}*` : pattern;
	const p = (caseSensitive ? raw : raw.toLowerCase()).replace(/\*+/g, "*");
	const matchOne = (w) => testRaw(p, caseSensitive ? w : w.toLowerCase(), false);
	const words = /\S+/g;
	return {
		lastIndex: 0,
		exec(text) {
			words.lastIndex = this.lastIndex;
			let m;
			while ((m = words.exec(text))) {
				let a = 0;
				let b = m[0].length;
				if (!anywhere) {
					while (a < b && !isWordChar(m[0][a])) a++;
					while (b > a && !isWordChar(m[0][b - 1])) b--;
				}
				const w = m[0].slice(a, b);
				if (w && w.length <= 300 && matchOne(w)) {
					this.lastIndex = words.lastIndex;
					const r = [w];
					r.index = m.index + a;
					return r;
				}
			}
			this.lastIndex = 0;
			return null;
		},
		test(text) {
			this.lastIndex = 0;
			const r = this.exec(text);
			this.lastIndex = 0;
			return !!r;
		},
	};
}

/** The regex for one rule, or { error } if it can't be used. */
export function ruleRegex(rule) {
	const flags = rule.caseSensitive ? "gu" : "giu";
	try {
		if (rule.match === "regex") {
			if (looksDangerous(rule.pattern)) return { error: "This pattern could be very slow — avoid repeating a repeated group like (a+)+" };
			const re = new RegExp(rule.pattern, flags);
			if (re.test("")) return { error: "This pattern matches empty text, so it would match every message" };
			if (tooSlow(re)) return { error: "This pattern could be very slow on some messages — simplify the repeated parts" };
			re.lastIndex = 0;
			return { re };
		}
		if (rule.pattern.includes("*")) return { re: wildcardWords(rule.pattern, rule.caseSensitive, rule.match === "anywhere") };
		const body = escapeRe(rule.pattern);
		const src = rule.match === "anywhere" ? body : WORD_EDGE_BEFORE + body + WORD_EDGE_AFTER;
		return { re: new RegExp(src, flags) };
	} catch (e) {
		return { error: "Not a valid regular expression: " + e.message.replace(/^Invalid regular expression: /, "") };
	}
}

/**
 * Build a matcher. match(text, ctx) → list of { index, length, ruleId } (empty = no highlight).
 * ctx: { myNick, fromNick, fromMask, channel, networkId, isQuery }
 */
export function compileHighlighter({ rules = [], exceptions = [], highlightNick = true } = {}) {
	const compiled = [];
	for (const r of normalizeRules(rules)) {
		if (!r.enabled) continue;
		const { re } = ruleRegex(r);
		if (!re) continue;
		const chans = r.channels
			.split(/[,\s]+/)
			.filter(Boolean)
			.map(globRe);
		compiled.push({ id: r.id, re, network: r.network, chans });
	}
	const except = normalizeExceptions(exceptions).map((m) => globRe(m.includes("!") || m.includes("@") ? m : `${m}!*@*`));
	return function match(text, ctx = {}) {
		if (!text) return [];
		if (except.length) {
			const mask = (ctx.fromMask || `${ctx.fromNick || ""}!*@*`).toLowerCase();
			const nickOnly = `${(ctx.fromNick || "").toLowerCase()}!*@*`;
			if (except.some((re) => re.test(mask) || re.test(nickOnly))) return [];
		}
		const hits = [];
		const scan = (re, id) => {
			re.lastIndex = 0;
			let m;
			let guard = 0;
			while ((m = re.exec(text)) && guard++ < 50) {
				if (!m[0].length) {
					re.lastIndex++;
					continue;
				}
				hits.push({ index: m.index, length: m[0].length, ruleId: id });
			}
		};
		if (highlightNick && ctx.myNick && !ctx.rulesOnly) scan(new RegExp(WORD_EDGE_BEFORE + escapeRe(ctx.myNick) + WORD_EDGE_AFTER, "giu"), "nick");
		const chan = (ctx.channel || "").toLowerCase();
		for (const c of compiled) {
			if (c.network && ctx.networkId && c.network !== ctx.networkId) continue;
			if (c.chans.length && !c.chans.some((re) => re.test(chan))) continue;
			scan(c.re, c.id);
		}
		return hits.sort((a, b) => a.index - b.index);
	};
}

/** Old settings ("highlightWords": ["a", "b"]) → rules. */
export function rulesFromWords(words) {
	return normalizeRules((words || []).map((w) => ({ pattern: String(w), match: "word" })));
}

/**
 * "Hidden lines": the same rules as highlights, but a match means the line is dropped instead of marked.
 * match(text, ctx) → true if any rule matches. IRC colour/bold codes are removed first, so the rule sees
 * what a person would read. Reuses the highlight matcher, so regexes get the same safety checks.
 */
export function compileHider(rules = []) {
	const match = compileHighlighter({ rules, highlightNick: false });
	return (text, ctx = {}) => {
		const plain = String(text || "").replace(/[\x02\x1d\x1f\x1e\x11\x16\x0f]|\x03\d{0,2}(,\d{1,2})?|\x04[0-9a-f]{0,6}(,[0-9a-f]{1,6})?/gi, "");
		return !!plain && match(plain, ctx).length > 0;
	};
}
