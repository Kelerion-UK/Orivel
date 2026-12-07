#!/usr/bin/env node
// Lists the interface's translatable text and what each language file is missing.
//   node scripts/i18n-check.js            → counts per language
//   node scripts/i18n-check.js --keys     → every English key (one per line)
//   node scripts/i18n-check.js --missing de → the English keys de.json doesn't translate
// Keys come from $t("…"), t("…"), $tn/tn(n, "…", "…") in client/src, and strings marked /* i18n */ "…".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "client", "src");
const STR = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\`(?:[^\`\\$]|\\.)*\`)`;
const patterns = [new RegExp(String.raw`\$?\bt\(\s*` + STR, "g"), new RegExp(String.raw`\$?\btn\(\s*[^,]+,\s*` + STR + String.raw`\s*,\s*` + STR, "g"), new RegExp(String.raw`/\*\s*i18n\s*\*/\s*` + STR, "g"), new RegExp(String.raw`\b(?:label|short|text|hint|why)\s*:\s*` + STR, "g")];

function unquote(s) {
	const q = s[0];
	const body = s.slice(1, -1);
	if (q === "`") return body.replace(/\\`/g, "`").replace(/\\\\/g, "\\");
	try {
		return JSON.parse(q === '"' ? s : '"' + body.replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');
	} catch {
		return body;
	}
}

export function collectKeys(dir = root) {
	const keys = new Set();
	const walk = (d) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) {
				if (e.name !== "locales") walk(p);
			} else if (/\.(vue|js)$/.test(e.name) && e.name !== "i18n.js") {
				const src = fs.readFileSync(p, "utf8");
				for (const re of patterns) {
					re.lastIndex = 0;
					let m;
					while ((m = re.exec(src))) for (const g of m.slice(1)) if (g) keys.add(unquote(g));
				}
			}
		}
	};
	walk(dir);
	// Not text: colours, certificate headers, CSS, URLs and host names, product names
	const notText = (k) => /^#[0-9a-f]{3,8}$/i.test(k) || /^-----/.test(k) || /^\.[\w-]+ \{/.test(k) || /^https?:\/\//.test(k) || /^[\w-]+(\.[\w-]+)+(,|:|$)/.test(k) || /^(AbuseIPDB|Shodan|Ergo|InspIRCd|UnrealIRCd|IRCCloud|ISUPPORT|WHOIS|BOT|Aa)$/.test(k);
	return [...keys].filter((k) => /[A-Za-z]/.test(k) && !notText(k)).sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const keys = collectKeys();
	const arg = process.argv[2];
	if (arg === "--keys") console.log(keys.join("\n"));
	else if (arg === "--json") console.log(JSON.stringify(keys, null, 1));
	else {
		const dir = path.join(root, "locales");
		const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
		const only = arg === "--missing" ? process.argv[3] : null;
		console.log(`${keys.length} English strings`);
		for (const f of files) {
			const code = f.slice(0, -5);
			if (only && code !== only) continue;
			const msgs = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
			const missing = keys.filter((k) => !msgs[k]);
			if (only) console.log(missing.join("\n"));
			else console.log(`${code.padEnd(6)} ${keys.length - missing.length}/${keys.length} translated`);
		}
	}
}
