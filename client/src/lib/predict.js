// Predictive text for the message box, T9-style: no AI, just counting. A dictionary ranked by how
// common each word is (SCOWL levels, see assets/words-en.LICENSE), plus every word seen in this
// browser's chat history and in what you send, counted, with how people capitalise it and which
// word tends to follow which. Words your server actually uses rise to the top. Nothing leaves the
// browser and nothing is stored: it's rebuilt from the history the page already has.
// Pure functions and a class, no Vue or DOM, so the tests can run it in Node.

import { editDistance } from "./autocorrect.js";

/** Points for a dictionary word by SCOWL level: the most common words count most. */
const TIER_SCORE = { 10: 8, 20: 6, 35: 4, 40: 2 };
const MAX_LEARNED = 60_000;
const MAX_FOLLOWERS = 40;

// A word: letters (any script) with inner apostrophes or hyphens ("don't", "self-aware").
const WORD_RE = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const SENTENCE_END = /[.!?;:]\s*$/;

/** Decode the front-coded list written by scripts/build-wordlist.js. */
export function decodeWordlist(text) {
	const words = [];
	let tier = 40;
	let prev = "";
	for (const line of String(text).split("\n")) {
		if (!line) continue;
		if (line[0] === "#") {
			tier = parseInt(line.slice(1), 10) || 40;
			prev = "";
			continue;
		}
		const keep = parseInt(line[0], 36);
		const w = prev.slice(0, keep) + line.slice(1);
		words.push({ word: w, tier });
		prev = w;
	}
	return words;
}

export class Predictor {
	constructor() {
		this.learned = new Map(); // lower → { count, forms: Map(form → count) }
		this.next = new Map(); // lower → Map(lower of the word after it → count)
		this.dict = new Map(); // lower → { word, tier }
		this.sortedKeys = []; // dictionary keys, sorted, for prefix search
	}

	setDictionary(text) {
		const map = new Map();
		for (const { word, tier } of decodeWordlist(text)) {
			const k = word.toLowerCase();
			const had = map.get(k);
			// Keep the most common spelling; lower case wins a tie ("may" over "May")
			if (!had || tier < had.tier || (tier === had.tier && word === k)) map.set(k, { word, tier });
		}
		this.dict = map;
		this.sortedKeys = [...map.keys()].sort();
	}

	/** Count the words in a line of chat. `weight`: your own lines count more than others'. */
	learn(text, weight = 1) {
		const clean = String(text || "").replace(URL_RE, " ");
		if (!clean.trim() || clean.startsWith("/")) return;
		for (const sentence of clean.split(/[.!?;:]+/)) {
			let prev = null;
			for (const m of sentence.matchAll(WORD_RE)) {
				const form = m[0];
				if (form.length > 30) {
					prev = null;
					continue;
				}
				const k = form.toLowerCase();
				let e = this.learned.get(k);
				if (!e) {
					if (this.learned.size >= MAX_LEARNED) continue;
					e = { count: 0, forms: new Map() };
					this.learned.set(k, e);
				}
				e.count += weight;
				e.forms.set(form, (e.forms.get(form) || 0) + weight);
				if (prev) {
					let f = this.next.get(prev);
					if (!f) this.next.set(prev, (f = new Map()));
					if (f.has(k) || f.size < MAX_FOLLOWERS) f.set(k, (f.get(k) || 0) + weight);
				}
				prev = k;
			}
		}
	}

	/** How a word is usually written: the most common form seen, else the dictionary's. */
	formOf(k) {
		const e = this.learned.get(k);
		if (e) {
			let best = null;
			let n = -1;
			for (const [form, c] of e.forms) if (c > n || (c === n && form === k)) [best, n] = [form, c];
			// A capitalised form only wins if it's the habit, not a sentence start now and then.
			if (best !== k && e.forms.get(k) && n < 2 * e.forms.get(k)) best = k;
			return best;
		}
		return this.dict.get(k)?.word || k;
	}

	/**
	 * Up to `limit` suggestions for the text before the cursor: completions of the word being typed
	 * (or spelling fixes, or a usual capitalisation), or after a space, words that usually come next.
	 * Each: { word, kind: "complete" | "fix" | "case" | "next" }.
	 */
	suggest(before, { limit = 3 } = {}) {
		const text = String(before || "");
		if (!text.trim() || text.trimStart().startsWith("/")) return [];
		const m = /([\p{L}\p{M}'’-]*)$/u.exec(text);
		const partial = m[1];
		const head = text.slice(0, text.length - partial.length);
		if (/\S$/.test(head)) return []; // inside something that isn't a word (a URL, :emoji…)
		const prevMatch = SENTENCE_END.test(head) ? null : /([\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*)\s*$/u.exec(head);
		const prev = prevMatch ? prevMatch[1].toLowerCase() : null;
		const followers = (prev && this.next.get(prev)) || null;

		if (!partial) {
			if (!followers) return [];
			return [...followers.entries()]
				.filter(([, c]) => c >= 2) // seen at least twice: a habit, not a one-off
				.sort((a, b) => b[1] - a[1])
				.slice(0, limit)
				.map(([k]) => ({ word: this.style(this.formOf(k), "", text), kind: "next" }));
		}

		const p = partial.toLowerCase();
		const scores = new Map();
		const add = (k, s) => scores.set(k, (scores.get(k) || 0) + s);
		for (const [k, e] of this.learned) if (k.startsWith(p) && k !== p) add(k, 4 + 3 * Math.log2(1 + e.count) + (followers?.get(k) || 0) * 6);
		for (let i = lowerBound(this.sortedKeys, p), n = 0; i < this.sortedKeys.length && n < 4000; i++, n++) {
			const k = this.sortedKeys[i];
			if (!k.startsWith(p)) break;
			if (k !== p) add(k, TIER_SCORE[this.dict.get(k).tier] || 1);
		}
		let out = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, limit).map(([k]) => ({ word: this.style(this.formOf(k), partial, text), kind: "complete" }));

		// The word as typed, but usually capitalised differently here (master → Master)
		const usual = this.learned.has(p) ? this.formOf(p) : null;
		if (usual && usual !== partial && usual.toLowerCase() === p && !/^[A-Z]/.test(partial)) out = [{ word: usual, kind: "case" }, ...out].slice(0, limit);

		// Spelling: only when it isn't a known word, and there's room
		if (out.length < limit && p.length >= 3 && !this.learned.has(p) && !this.dict.has(p)) {
			const max = p.length >= 7 ? 2 : 1;
			const fixes = [];
			const consider = (k, base) => {
				if (k[0] !== p[0] || Math.abs(k.length - p.length) > max || scores.has(k)) return;
				const d = editDistance(p, k, max);
				if (d <= max) fixes.push([k, base - d * 3]);
			};
			for (const [k, e] of this.learned) consider(k, 6 + Math.log2(1 + e.count));
			for (let i = lowerBound(this.sortedKeys, p[0]); i < this.sortedKeys.length && this.sortedKeys[i][0] === p[0]; i++) consider(this.sortedKeys[i], TIER_SCORE[this.dict.get(this.sortedKeys[i]).tier] || 1);
			const seenFix = new Set(out.map((x) => x.word.toLowerCase()));
			for (const [k] of fixes.sort((a, b) => b[1] - a[1])) {
				if (out.length >= limit) break;
				if (seenFix.has(k)) continue;
				seenFix.add(k);
				out.push({ word: this.style(this.formOf(k), partial, text), kind: "fix" });
			}
		}
		return out;
	}

	/** Match what was typed: a capital first letter (or a sentence start) stays capitalised, ALL CAPS stays. */
	style(word, partial, text) {
		if (partial.length > 1 && partial === partial.toUpperCase() && /\p{L}/u.test(partial)) return word.toUpperCase();
		const sentenceStart = !text.slice(0, text.length - partial.length).trim() || SENTENCE_END.test(text.slice(0, text.length - partial.length));
		if (/^\p{Lu}/u.test(partial) || (!partial && sentenceStart)) return word.charAt(0).toUpperCase() + word.slice(1);
		return word;
	}
}

function lowerBound(arr, x) {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (arr[mid] < x) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Replace the word being typed (or add the next one) with `word`, plus a space. */
export function applySuggestion(before, word) {
	const m = /([\p{L}\p{M}'’-]*)$/u.exec(before);
	return before.slice(0, before.length - m[1].length) + word + " ";
}
