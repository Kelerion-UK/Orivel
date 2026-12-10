import { reactive } from "vue";
// mIRC formatting → styled spans, plus URL / channel linkification.
// https://modern.ircdocs.horse/formatting.html

export const IRC_COLORS = [
	"#ffffff", "#000000", "#00007f", "#009300", "#ff0000", "#7f0000", "#9c009c", "#fc7f00",
	"#ffff00", "#00fc00", "#009393", "#00ffff", "#0000fc", "#ff00ff", "#7f7f7f", "#d2d2d2",
	"#470000", "#472100", "#474700", "#324700", "#004700", "#00472c", "#004747", "#002747", "#000047", "#2e0047", "#470047", "#47002a",
	"#740000", "#743a00", "#747400", "#517400", "#007400", "#007449", "#007474", "#004074", "#000074", "#4b0074", "#740074", "#740045",
	"#b50000", "#b56300", "#b5b500", "#7db500", "#00b500", "#00b571", "#00b5b5", "#0063b5", "#0000b5", "#7500b5", "#b500b5", "#b5006b",
	"#ff0000", "#ff8c00", "#ffff00", "#b2ff00", "#00ff00", "#00ffa0", "#00ffff", "#008cff", "#0000ff", "#a500ff", "#ff00ff", "#ff0098",
	"#ff5959", "#ffb459", "#ffff71", "#cfff60", "#6fff6f", "#65ffc9", "#6dffff", "#59b4ff", "#5959ff", "#c459ff", "#ff66ff", "#ff59bc",
	"#ff9c9c", "#ffd39c", "#ffff9c", "#e2ff9c", "#9cff9c", "#9cffdb", "#9cffff", "#9cd3ff", "#9c9cff", "#dc9cff", "#ff9cff", "#ff94d3",
	"#000000", "#131313", "#282828", "#363636", "#4d4d4d", "#656565", "#818181", "#9f9f9f", "#bcbcbc", "#e2e2e2", "#ffffff",
];

/** Parse formatting codes into [{text, style:{b,i,u,s,m,fg,bg}}] */
export function parseFormatting(input) {
	const out = [];
	let style = {};
	let buf = "";
	const push = () => {
		if (buf) out.push({ text: buf, style: { ...style } });
		buf = "";
	};
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		switch (c) {
			case "\x02": push(); style.b = !style.b; break;
			case "\x1D": push(); style.i = !style.i; break;
			case "\x1F": push(); style.u = !style.u; break;
			case "\x1E": push(); style.s = !style.s; break;
			case "\x11": push(); style.m = !style.m; break;
			case "\x16": push(); style.r = !style.r; break;
			case "\x0F": push(); style = {}; break;
			case "\x03": {
				push();
				const m = /^(\d{1,2})(?:,(\d{1,2}))?/.exec(input.slice(i + 1));
				if (m) {
					style.fg = IRC_COLORS[+m[1]] ?? undefined;
					if (+m[1] === 99) style.fg = undefined;
					if (m[2] !== undefined) style.bg = +m[2] === 99 ? undefined : IRC_COLORS[+m[2]];
					i += m[0].length;
				} else {
					style.fg = style.bg = undefined;
				}
				break;
			}
			case "\x04": {
				push();
				const m = /^([0-9a-fA-F]{6})(?:,([0-9a-fA-F]{6}))?/.exec(input.slice(i + 1));
				if (m) {
					style.fg = "#" + m[1];
					if (m[2]) style.bg = "#" + m[2];
					i += m[0].length;
				} else style.fg = style.bg = undefined;
				break;
			}
			default:
				if (c < " " && c !== "\n" && c !== "\t") break; // drop other control chars
				buf += c;
		}
	}
	push();
	return out;
}

export function stripFormatting(s) {
	return String(s || "").replace(/\x03(\d{1,2}(,\d{1,2})?)?|\x04([0-9a-fA-F]{6}(,[0-9a-fA-F]{6})?)?|[\x02\x1D\x1F\x1E\x11\x16\x0F]/g, "");
}

const URL_RE = /\b((?:https?:\/\/|ircs?:\/\/|www\.)[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}])|(^|[\s(])(#[^\s,:\x07]{1,64}[^\s,:\x07.!?)])/gi;

/** Split plain text into text / url / channel segments. */
// IP addresses (for IRC operators: "nick!account@172.115.93.47", "[2001:db8::1]")
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`(?<![\\w.:-])(${OCTET}(?:\\.${OCTET}){3})(?![\\w-]|\\.[\\w-])`, "g");
const IPV6_RE = /(?<![\w:.])((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})(?![\w:.])/gi;
function isIPv6(s) {
	if (!/[0-9a-f]/i.test(s)) return false;
	const dbl = s.split("::").length - 1;
	if (dbl > 1) return false;
	const groups = s.split(":");
	if (groups.some((g) => g.length > 4)) return false;
	// "10:22:33" (a time) has no "::" and too few groups
	return dbl === 1 ? groups.length <= 8 : groups.length === 8 && groups.every((g) => g.length);
}
/** Find IP addresses in plain text: [{ index, ip }] */
/**
 * "6.2.7.1" in a module list (/MODULE: "labeled-response 6.2.7.1 - Labeled response CAP") is a version,
 * not an address. Only two narrow cases are skipped, so IPs in #services, server notices and log
 * channels always stay linked: a dotted quad right after "v"/"ver"/"version", or one of single-digit
 * parts followed by " - <description> - by <author>" (the module-list layout).
 */
export function looksLikeVersion(text, index, ip) {
	const before = text.slice(Math.max(0, index - 12), index);
	if (/(?:\bv|\bver(?:sion)?[\s:=]*)$/i.test(before)) return true;
	const after = text.slice(index + ip.length, index + ip.length + 300);
	return ip.split(".").every((p) => p.length === 1) && / - .* - by \S/.test(after);
}

export function findIPs(text) {
	const out = [];
	IPV4_RE.lastIndex = 0;
	let m;
	while ((m = IPV4_RE.exec(text))) if (!looksLikeVersion(text, m.index + m[0].indexOf(m[1]), m[1])) out.push({ index: m.index, ip: m[1] });
	IPV6_RE.lastIndex = 0;
	while ((m = IPV6_RE.exec(text))) if (isIPv6(m[1])) out.push({ index: m.index, ip: m[1] });
	return out.sort((a, b) => a.index - b.index);
}

export function linkify(text) {
	const out = [];
	let last = 0;
	URL_RE.lastIndex = 0;
	let m;
	while ((m = URL_RE.exec(text))) {
		if (m[1]) {
			let url = m[1];
			// keep balanced parentheses, e.g. wikipedia links: /wiki/Foo_(bar)
			if (url.includes("(") && !url.includes(")") && text[m.index + url.length] === ")") url += ")";
			if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
			out.push({ type: "url", text: url, href: url.startsWith("www.") ? "https://" + url : url });
			last = m.index + url.length;
		} else if (m[3]) {
			const start = m.index + m[2].length;
			if (start > last) out.push({ type: "text", text: text.slice(last, start) });
			out.push({ type: "channel", text: m[3] });
			last = start + m[3].length;
		}
	}
	if (last < text.length) out.push({ type: "text", text: text.slice(last) });
	return out;
}

export function extractUrls(text) {
	return linkify(stripFormatting(text)).filter((s) => s.type === "url" && !/^ircs?:/i.test(s.href)).map((s) => s.href);
}

// `code` and ```blocks```, as other chat apps write them. A backtick is also a legal nick character ("ka`ziah"),
// so an inline one only counts at the start of a word and must close at the end of one.
const CODE_RE = /```\n?([\s\S]+?)\n?```|(?<![^\s([{"'])`(?=\S)([^`\n]*?[^`\s])`(?![^\s.,:;!?)\]}"'])/g;

export function splitCode(text) {
	const out = [];
	let last = 0;
	for (const m of text.matchAll(CODE_RE)) {
		if (m.index > last) out.push({ text: text.slice(last, m.index) });
		out.push({ type: "code", block: m[1] !== undefined, text: m[1] ?? m[2] });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out;
}

/** Full render model: formatting spans, each split into code and link segments. */
export function renderModel(text) {
	const spans = parseFormatting(text || "");
	const out = [];
	for (const span of spans) {
		for (const part of splitCode(span.text)) {
			if (part.type === "code") out.push({ ...part, style: span.style }); // no links or highlights inside code
			else for (const seg of linkify(part.text)) out.push({ ...seg, style: span.style });
		}
	}
	return out;
}

// Colours sent in messages (mIRC codes): "readable" lifts colours that would be hard to read on the
// theme's background (navy on dark brown → a lighter blue, same hue); "exact" shows them as sent; "off" ignores them.
export const textColors = reactive({ mode: "readable", bgLum: 0.02 });
function parseColor(c) {
	let m = /^#([0-9a-f]{3})$/i.exec(c);
	if (m) return [...m[1]].map((x) => parseInt(x + x, 16));
	m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(c);
	if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
	m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/i.exec(c);
	return m ? [+m[1], +m[2], +m[3]] : null;
}
function luminance([r, g, b]) {
	const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** Tell the colour logic what the chat background is (called when the theme changes). */
export function setTextBackground(color) {
	const rgb = parseColor(String(color || "").trim());
	if (rgb) textColors.bgLum = luminance(rgb);
}
const readableCache = new Map();
export function readableColor(fg) {
	const bgL = textColors.bgLum;
	const key = fg + "|" + bgL.toFixed(4);
	if (readableCache.has(key)) return readableCache.get(key);
	const rgb = parseColor(fg);
	let out = fg;
	if (rgb && contrast(luminance(rgb), bgL) < 4.5) {
		const target = bgL < 0.18 ? 255 : 0; // lighten on dark themes, darken on light ones
		for (let t = 0.1; t <= 1.001; t += 0.05) {
			const mixed = rgb.map((v) => Math.round(v + (target - v) * t));
			if (contrast(luminance(mixed), bgL) >= 4.5) {
				out = "#" + mixed.map((v) => v.toString(16).padStart(2, "0")).join("");
				break;
			}
		}
	}
	if (readableCache.size > 500) readableCache.clear();
	readableCache.set(key, out);
	return out;
}

export function styleFor(s) {
	if (!s) return null;
	const css = {};
	if (s.b) css.fontWeight = "700";
	if (s.i) css.fontStyle = "italic";
	const deco = [];
	if (s.u) deco.push("underline");
	if (s.s) deco.push("line-through");
	if (deco.length) css.textDecoration = deco.join(" ");
	if (s.m) {
		css.fontFamily = "var(--font-mono)";
		css.background = "var(--code-bg)";
		css.padding = "0 .25em";
		css.borderRadius = "4px";
	}
	const mode = textColors.mode;
	let fg = mode === "off" ? null : s.fg;
	let bg = mode === "off" ? null : s.bg;
	// Only text on the theme's own background needs lifting; a sender's own fg-on-bg pair is kept
	if (fg && !bg && mode !== "exact") fg = readableColor(fg);
	if (s.r) [fg, bg] = [bg || "var(--bg)", fg || "var(--text)"];
	if (fg) css.color = fg;
	if (bg) {
		css.background = bg;
		css.borderRadius = "3px";
	}
	return Object.keys(css).length ? css : null;
}

// ---------- nick helpers ----------

export function hashString(s) {
	let h = 0;
	for (const c of String(s).toLowerCase()) h = (Math.imul(31, h) + c.codePointAt(0)) | 0;
	return Math.abs(h);
}

export function nickHue(nick) {
	return hashString(nick) % 360;
}

// The prefs live in the store, which imports this file: it hands over a getter (bindNickPrefs).
let nickPrefs = () => ({});
export function bindNickPrefs(fn) {
	nickPrefs = fn;
}

/** A colour you picked for this person (right-click their name → Colour), or null. */
export function customNickColor(nick) {
	const c = nickPrefs().nickColorOverrides?.[fold(nick)];
	return /^#[0-9a-f]{6}$/i.test(c || "") ? c : null;
}

export function nickColor(nick) {
	return customNickColor(nick) || `hsl(${nickHue(nick)} var(--nick-s) var(--nick-l))`;
}

/** Style for a nick: your own pick for them always shows; otherwise their profile colour or the
 *  generated one, when nick colours are on. */
export function nickStyle(nick, profileColor) {
	const mine = customNickColor(nick);
	if (mine) return { color: mine };
	if (!nickPrefs().nickColors) return null;
	return { color: /^#[0-9a-f]{3,8}$/i.test(profileColor || "") ? profileColor : nickColor(nick) };
}

export function fold(s) {
	return String(s || "").toLowerCase().replace(/\[/g, "{").replace(/\]/g, "}").replace(/\\/g, "|").replace(/~/g, "^");
}

export function initials(name) {
	const clean = String(name || "?").replace(/^[^a-zA-Z0-9\p{L}]+/u, "");
	const parts = clean.split(/[\s_\-.|]+/).filter(Boolean);
	if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
	return (clean.slice(0, 2) || "?").toUpperCase();
}
