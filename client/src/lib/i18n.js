// Interface translations. The English text is the key (gettext style): t("Mark as read").
// Each language is a JSON file in ../locales, { "English": "Translation" }, loaded only when chosen.
// Anything missing falls back to English, so a partial translation is fine.
//
// Placeholders: t("Message {name}", { name }). Plurals: tn(n, "{n} guest", "{n} guests").
//
// Adding a language: add it to LANGUAGES and drop <code>.json next to the others (copy de.json and
// translate the values; `node scripts/i18n-check.js` lists what's missing).
import { reactive } from "vue";

// flag: an emoji flag for the picker (a language isn't a country; this is just the usual shorthand).
// english: the name in English, shown under the native one.
// base: another language whose file is loaded first, so this one's file holds only what differs (pt-PT on pt-BR).
export const LANGUAGES = [
	{ code: "en-GB", name: "English (UK)", english: "English (UK)", flag: "🇬🇧" }, // the source text: no file
	{ code: "en-US", name: "English (US)", english: "English (US)", flag: "🇺🇸" },
	{ code: "cy", name: "Cymraeg", english: "Welsh", flag: "🏴󠁧󠁢󠁷󠁬󠁳󠁿" },
	{ code: "es", name: "Español", english: "Spanish", flag: "🇪🇸" },
	{ code: "zh-CN", name: "简体中文", english: "Chinese (Simplified)", flag: "🇨🇳" },
	{ code: "ar", name: "العربية", english: "Arabic", flag: "🇸🇦", rtl: true },
	{ code: "pt-BR", name: "Português (Brasil)", english: "Portuguese (Brazil)", flag: "🇧🇷" },
	{ code: "pt-PT", name: "Português (Portugal)", english: "Portuguese (Portugal)", flag: "🇵🇹", base: "pt-BR" },
	{ code: "id", name: "Bahasa Indonesia", english: "Indonesian", flag: "🇮🇩" },
	{ code: "fr", name: "Français", english: "French", flag: "🇫🇷" },
	{ code: "it", name: "Italiano", english: "Italian", flag: "🇮🇹" },
	{ code: "nl", name: "Nederlands", english: "Dutch", flag: "🇳🇱" },
	{ code: "ja", name: "日本語", english: "Japanese", flag: "🇯🇵" },
	{ code: "ru", name: "Русский", english: "Russian", flag: "🇷🇺" },
	{ code: "de", name: "Deutsch", english: "German", flag: "🇩🇪" },
];

// Vite turns this call into a map of lazy imports at build time. (Not "import.meta.glob ? … : …":
// the bare property doesn't exist in the browser, so that always took the empty branch.) Node, in
// the tests, has no import.meta.glob at all.
let loaders = {};
try {
	loaders = import.meta.glob("../locales/*.json", { import: "default" });
} catch {}

export const i18n = reactive({ lang: "en-GB", messages: {}, rtl: false, app: "Orivel" });

/**
 * The installation's name (config "name"): interface text says it wherever it says "Orivel". A name, so
 * every translation keeps "Orivel" as is, and it's swapped here, after translating.
 */
export function setAppName(name) {
	i18n.app = (typeof name === "string" && name.trim()) || "Orivel";
}
export const appName = () => i18n.app;
const named = (s) => (i18n.app !== "Orivel" && s.includes("Orivel") ? s.replace(/\bOrivel\b/g, i18n.app) : s);

/** "auto" → the browser's language if we have it, else English. */
export function resolveLanguage(pref, navLangs = typeof navigator !== "undefined" ? navigator.languages || [navigator.language] : []) {
	if (pref === "en") pref = "en-GB"; // saved before English was split into UK and US
	if (pref && pref !== "auto" && LANGUAGES.some((l) => l.code === pref)) return pref;
	for (const n of navLangs || []) {
		const exact = LANGUAGES.find((l) => l.code.toLowerCase() === String(n).toLowerCase());
		if (exact) return exact.code;
		const base = LANGUAGES.find((l) => l.code.split("-")[0] === String(n).split("-")[0].toLowerCase());
		if (base) return base.code;
	}
	return "en-GB";
}

/** Switch language (loads its file; English needs none). */
export async function setLanguage(pref) {
	const code = resolveLanguage(pref);
	let messages = {};
	if (code !== "en-GB") {
		const base = LANGUAGES.find((l) => l.code === code)?.base;
		for (const c of base ? [base, code] : [code]) {
			const load = loaders[`../locales/${c}.json`];
			try {
				messages = { ...messages, ...(load ? await load() : {}) };
			} catch {}
		}
	}
	i18n.messages = messages;
	i18n.lang = code;
	i18n.rtl = !!LANGUAGES.find((l) => l.code === code)?.rtl;
	if (typeof document !== "undefined") {
		document.documentElement.lang = code;
		document.documentElement.dir = i18n.rtl ? "rtl" : "ltr";
	}
	return code;
}

function fill(s, vars) {
	s = named(s);
	if (!vars) return s;
	return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** Translate. Reading i18n.messages makes Vue re-render when the language changes. */
export function t(s, vars) {
	const tr = i18n.messages[s];
	return fill(typeof tr === "string" && tr ? tr : s, vars);
}

/** Plural: tn(3, "{n} guest", "{n} guests"). Translations may give an object { one, other }. */
// A language file gives either two strings (one for each English key) or, for languages with more
// forms, an object on the plural key: { "one": …, "few": …, "many": …, "other": … }.
export function tn(n, one, other, vars = {}) {
	const v = { n, ...vars };
	let cat = n === 1 ? "one" : "other";
	try {
		cat = new Intl.PluralRules(i18n.lang).select(n);
	} catch {}
	const forms = i18n.messages[other];
	if (forms && typeof forms === "object") return fill(forms[cat] ?? forms.other ?? (n === 1 ? one : other), v);
	const key = cat === "one" ? one : other;
	const tr = i18n.messages[key];
	return fill(typeof tr === "string" && tr ? tr : n === 1 ? one : other, v);
}
