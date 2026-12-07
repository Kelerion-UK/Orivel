#!/usr/bin/env node
// Builds client/src/assets/words-en.txt (the predictive-text dictionary) from SCOWL
// (http://wordlist.aspell.net, see words-en.LICENSE).
//
//   node scripts/build-wordlist.js <path to scowl-YYYY.MM.DD/final>
//
// SCOWL's size levels stand in for how common a word is (10 = the most common ~4,000), the way
// T9 ranked its dictionary. Output: one section per level ("#10", "#20"…), words sorted and
// front-coded — each line is <letters shared with the previous word, base 36><rest of the word> —
// which about halves the size. Possessives ('s), proper names and abbreviations are left out.
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
if (!dir || !fs.existsSync(path.join(dir, "english-words.10"))) {
	console.error("Usage: node scripts/build-wordlist.js <scowl>/final");
	process.exit(1);
}
const LEVELS = [10, 20, 35, 40];
const LISTS = ["english-words", "british-words", "english-contractions"];
const UPPER_LEVELS = new Set([10, 35]); // days, months, nationalities…; not the long tail of names

const seen = new Set();
const out = [];
for (const level of LEVELS) {
	const words = [];
	const lists = [...LISTS, ...(UPPER_LEVELS.has(level) ? ["english-upper", "british-upper"] : [])];
	for (const list of lists) {
		const file = path.join(dir, `${list}.${level}`);
		if (!fs.existsSync(file)) continue;
		for (const w of fs.readFileSync(file, "latin1").split(/\r?\n/)) {
			if (!w || w.endsWith("'s") || /[^A-Za-zÀ-ÿ'-]/.test(w) || seen.has(w)) continue;
			seen.add(w);
			words.push(w);
		}
	}
	words.sort();
	out.push(`#${level}`);
	let prev = "";
	for (const w of words) {
		let k = 0;
		while (k < w.length && k < prev.length && k < 35 && w[k] === prev[k]) k++;
		out.push(k.toString(36) + w.slice(k));
		prev = w;
	}
}
const target = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "client", "src", "assets", "words-en.txt");
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, out.join("\n") + "\n");
console.log(`${seen.size} words → ${path.relative(process.cwd(), target)} (${(fs.statSync(target).size / 1024).toFixed(0)} KB)`);
