// Theme engine: themes are plain JSON objects mapped onto CSS custom properties.
// Users can create, edit, import and export them; they sync across devices via server settings.

export const COLOR_VARS = [
	{ group: "Surfaces", key: "bg", label: "App background" },
	{ group: "Surfaces", key: "bgSidebar", label: "Sidebar" },
	{ group: "Surfaces", key: "bgElevated", label: "Panels & popovers" },
	{ group: "Surfaces", key: "bgInput", label: "Input fields" },
	{ group: "Surfaces", key: "bgHover", label: "Hover" },
	{ group: "Surfaces", key: "bgActive", label: "Selected item" },
	{ group: "Surfaces", key: "border", label: "Borders" },
	{ group: "Text", key: "text", label: "Primary text" },
	{ group: "Text", key: "textMuted", label: "Secondary text" },
	{ group: "Text", key: "textFaint", label: "Faint text / timestamps" },
	{ group: "Text", key: "link", label: "Links" },
	{ group: "Accent", key: "accent", label: "Accent" },
	{ group: "Accent", key: "accentText", label: "Text on accent" },
	{ group: "Accent", key: "mentionBg", label: "Mention background" },
	{ group: "Accent", key: "mentionBorder", label: "Mention edge" },
	{ group: "Accent", key: "unread", label: "Unread badge" },
	{ group: "Accent", key: "highlightBadge", label: "Mention badge" },
	{ group: "Messages", key: "selfBubble", label: "Own message bubble" },
	{ group: "Messages", key: "otherBubble", label: "Others' bubble" },
	// `follows`: not set by any built-in theme; looks like that colour until someone picks one.
	{ group: "Messages", key: "actionText", label: "/me text", follows: "text" },
	{ group: "Messages", key: "joinHighlight", label: "Join highlight", follows: "success" },
	{ group: "Messages", key: "eventText", label: "Leaves, modes, other events" },
	{ group: "Messages", key: "codeBg", label: "Code / quote background" },
	{ group: "Status", key: "success", label: "Online / success" },
	{ group: "Status", key: "warning", label: "Away / warning" },
	{ group: "Status", key: "danger", label: "Error / danger" },
	// The sidebar's own colours, for a dark sidebar beside a light chat (The Lounge's look). Each looks like the
	// main colour until it's given one; themeToCSS sets them on .sidebar only.
	{ group: "Sidebar", key: "sidebarText", label: "Sidebar text", follows: "text" },
	{ group: "Sidebar", key: "sidebarTextMuted", label: "Sidebar secondary text", follows: "textMuted" },
	{ group: "Sidebar", key: "sidebarHover", label: "Sidebar hover", follows: "bgHover" },
	{ group: "Sidebar", key: "sidebarActive", label: "Sidebar selected item", follows: "bgActive" },
	{ group: "Sidebar", key: "sidebarBorder", label: "Sidebar borders", follows: "border" },
];
// sidebar colour → the variable it replaces inside the sidebar
const SIDEBAR_VARS = { sidebarText: ["--text", "--text-faint"], sidebarTextMuted: ["--text-muted"], sidebarHover: ["--bg-hover"], sidebarActive: ["--bg-active"], sidebarBorder: ["--border"] };

// Every named font below except the "System"/"Serif" stacks ships with Orivel (styles/fonts.css, built by
// scripts/build-fonts.js), so it looks the same on every device. Keep the existing values unchanged:
// saved themes store the value, and the built-in themes pick by index.
export const FONT_UI = [
	{ label: "System", value: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
	{ label: "Inter", value: 'Inter, "SF Pro Text", system-ui, sans-serif' },
	{ label: "Rounded (Nunito)", value: '"SF Pro Rounded", "Nunito", "Varela Round", ui-rounded, system-ui, sans-serif' },
	{ label: "Serif (system)", value: 'Charter, "Iowan Old Style", Georgia, "Times New Roman", serif' },
	{ label: "Monospace (JetBrains Mono)", value: '"JetBrains Mono", "Fira Code", ui-monospace, Menlo, Consolas, monospace' },
	{ label: "Atkinson Hyperlegible (easy to read)", value: '"Atkinson Hyperlegible Next", system-ui, sans-serif' },
	{ label: "Lexend", value: 'Lexend, system-ui, sans-serif' },
	{ label: "IBM Plex Sans", value: '"IBM Plex Sans", system-ui, sans-serif' },
	{ label: "Source Serif", value: '"Source Serif 4", Georgia, serif' },
	{ label: "Lora", value: 'Lora, Georgia, serif' },
	{ label: "OpenDyslexic", value: 'OpenDyslexic, system-ui, sans-serif' },
	{ label: "Comic Neue", value: '"Comic Neue", "Comic Sans MS", system-ui, sans-serif' },
];
export const FONT_MONO = [
	{ label: "System mono", value: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace' },
	{ label: "JetBrains Mono", value: '"JetBrains Mono", "Fira Code", "Cascadia Code", ui-monospace, monospace' },
	{ label: "Fira Code", value: '"Fira Code", ui-monospace, monospace' },
	{ label: "Source Code Pro", value: '"Source Code Pro", ui-monospace, monospace' },
	{ label: "IBM Plex Mono", value: '"IBM Plex Mono", ui-monospace, monospace' },
	{ label: "Cascadia Code", value: '"Cascadia Code", ui-monospace, monospace' },
];

const base = {
	radius: 10,
	fontSize: 15,
	fontUi: FONT_UI[0].value,
	fontMono: FONT_MONO[0].value,
	nickSaturation: 65,
	nickLightness: 68,
	wallpaper: "",
	wallpaperDim: 70,
	blur: 0,
	customCSS: "",
};

export const BUILTIN_THEMES = [
	{
		...base,
		id: "midnight",
		name: "Midnight",
		author: "Orivel",
		dark: true,
		colors: {
			bg: "#14161f", bgSidebar: "#0f1118", bgElevated: "#1c1f2b", bgInput: "#1f2230", bgHover: "#1d2030", bgActive: "#2a2e44",
			border: "#272a3a", text: "#e6e8f2", textMuted: "#a3a8c0", textFaint: "#6c718a", link: "#7fb4ff",
			accent: "#8b7cff", accentText: "#ffffff", mentionBg: "#2b2540", mentionBorder: "#8b7cff", unread: "#5d6380", highlightBadge: "#ff5f7e",
			selfBubble: "#2f2a5c", otherBubble: "#1f2232", eventText: "#7a7f99", codeBg: "#10121a",
			success: "#3fd08a", warning: "#f5b74a", danger: "#ff5f6d",
		},
	},
	{
		...base,
		id: "daylight",
		name: "Daylight",
		author: "Orivel",
		dark: false,
		nickSaturation: 70,
		nickLightness: 38,
		colors: {
			bg: "#ffffff", bgSidebar: "#f3f4f8", bgElevated: "#ffffff", bgInput: "#f3f4f8", bgHover: "#eef0f6", bgActive: "#e2e5ff",
			border: "#e1e3eb", text: "#1d2030", textMuted: "#565b70", textFaint: "#8d92a5", link: "#2f62d8",
			accent: "#5b4cf0", accentText: "#ffffff", mentionBg: "#fff4d6", mentionBorder: "#f2b33d", unread: "#9095aa", highlightBadge: "#e5384f",
			selfBubble: "#e8e5ff", otherBubble: "#f1f2f6", eventText: "#8b90a3", codeBg: "#f1f2f6",
			success: "#1f9d5c", warning: "#c98a12", danger: "#d63447",
		},
	},
	{
		// The Lounge's default theme (v4.5.2, client/css/style.css, MIT licence): blue-grey sidebar, white chat,
		// green links, beige highlights. Best with Settings → Appearance → Classic messages.
		...base,
		id: "lounge",
		name: "The Lounge",
		author: "Orivel",
		dark: false,
		radius: 3,
		fontSize: 14,
		nickSaturation: 60,
		nickLightness: 40,
		colors: {
			bg: "#ffffff", bgSidebar: "#415364", bgElevated: "#ffffff", bgInput: "#ffffff", bgHover: "#f4f5f7", bgActive: "#e8ecef",
			border: "#e7e7e7", text: "#222222", textMuted: "#767676", textFaint: "#999999", link: "#50a656",
			accent: "#50a656", accentText: "#ffffff", mentionBg: "#efe8dc", mentionBorder: "#b08c4f", unread: "#4b5c6c", highlightBadge: "#e74c3c",
			selfBubble: "#eef7ef", otherBubble: "#f4f5f7", eventText: "#767676", codeBg: "#f9f2f4",
			success: "#2ecc40", warning: "#f39c12", danger: "#e74c3c",
			sidebarText: "#b7c5d1", sidebarTextMuted: "#8a9aa9", sidebarHover: "#384858", sidebarActive: "#303e4a", sidebarBorder: "#3a4b5b",
		},
	},
	{
		...base,
		id: "fjord",
		name: "Fjord",
		author: "Orivel",
		dark: true,
		radius: 8,
		nickSaturation: 45,
		nickLightness: 70,
		colors: {
			bg: "#2e3440", bgSidebar: "#272c36", bgElevated: "#353c4a", bgInput: "#3b4252", bgHover: "#363d4b", bgActive: "#434c5e",
			border: "#3b4252", text: "#eceff4", textMuted: "#c0c7d4", textFaint: "#7f8a9e", link: "#88c0d0",
			accent: "#88c0d0", accentText: "#2e3440", mentionBg: "#3e4a5c", mentionBorder: "#ebcb8b", unread: "#5e6a80", highlightBadge: "#bf616a",
			selfBubble: "#3b4d5e", otherBubble: "#353c4a", eventText: "#7f8a9e", codeBg: "#272c36",
			success: "#a3be8c", warning: "#ebcb8b", danger: "#bf616a",
		},
	},
	{
		...base,
		id: "nightshade",
		name: "Nightshade",
		author: "Orivel",
		dark: true,
		radius: 14,
		nickSaturation: 80,
		nickLightness: 72,
		colors: {
			bg: "#1e1a2b", bgSidebar: "#17141f", bgElevated: "#282238", bgInput: "#2a2439", bgHover: "#272137", bgActive: "#3b3054",
			border: "#332b47", text: "#f4f0ff", textMuted: "#bdb2d9", textFaint: "#7d7299", link: "#8be9fd",
			accent: "#ff79c6", accentText: "#1e1a2b", mentionBg: "#3d2440", mentionBorder: "#ff79c6", unread: "#6b5f8a", highlightBadge: "#ff5555",
			selfBubble: "#4a2c55", otherBubble: "#2a2439", eventText: "#7d7299", codeBg: "#17141f",
			success: "#50fa7b", warning: "#f1fa8c", danger: "#ff5555",
		},
	},
	{
		...base,
		id: "ember",
		name: "Ember",
		author: "Orivel",
		dark: true,
		nickSaturation: 70,
		nickLightness: 66,
		colors: {
			bg: "#1c1714", bgSidebar: "#15110f", bgElevated: "#26201b", bgInput: "#2a221d", bgHover: "#251e19", bgActive: "#3a2c22",
			border: "#33291f", text: "#f5ebe1", textMuted: "#c7b5a4", textFaint: "#8a7766", link: "#ffb86b",
			accent: "#ff7a3d", accentText: "#1c1714", mentionBg: "#3b2516", mentionBorder: "#ff7a3d", unread: "#6e5a49", highlightBadge: "#ff4d4d",
			selfBubble: "#43281a", otherBubble: "#2a221d", eventText: "#8a7766", codeBg: "#15110f",
			success: "#8fd46b", warning: "#ffc145", danger: "#ff5a4d",
		},
	},
	{
		...base,
		id: "terminal",
		name: "Terminal",
		author: "Orivel",
		dark: true,
		radius: 0,
		fontSize: 14,
		fontUi: FONT_UI[4].value,
		fontMono: FONT_MONO[1].value,
		nickSaturation: 70,
		nickLightness: 60,
		colors: {
			bg: "#050806", bgSidebar: "#020403", bgElevated: "#0b120d", bgInput: "#08100a", bgHover: "#0d1a10", bgActive: "#123019",
			border: "#143a1f", text: "#b6ffc4", textMuted: "#6fd889", textFaint: "#3a8a4f", link: "#5cf2ff",
			accent: "#33ff66", accentText: "#020403", mentionBg: "#1a2a0b", mentionBorder: "#e6ff33", unread: "#1f6b34", highlightBadge: "#ff3355",
			selfBubble: "#0f2615", otherBubble: "#08100a", eventText: "#2f7a43", codeBg: "#020403",
			success: "#33ff66", warning: "#e6ff33", danger: "#ff3355",
		},
		customCSS: ".msg-text { text-shadow: 0 0 6px rgba(51,255,102,.25); }",
	},
	{
		...base,
		id: "sakura",
		name: "Sakura",
		author: "Orivel",
		dark: false,
		radius: 16,
		fontUi: FONT_UI[2].value,
		nickSaturation: 60,
		nickLightness: 42,
		colors: {
			bg: "#fff8fa", bgSidebar: "#fdeef3", bgElevated: "#ffffff", bgInput: "#fdeef3", bgHover: "#fbe4ec", bgActive: "#f8d3e0",
			border: "#f3d7e1", text: "#3b2430", textMuted: "#7a5867", textFaint: "#b08a9a", link: "#c2416f",
			accent: "#e0568a", accentText: "#ffffff", mentionBg: "#fff0c7", mentionBorder: "#f0a830", unread: "#c49aab", highlightBadge: "#e0365c",
			selfBubble: "#fbd9e6", otherBubble: "#f9ecf1", eventText: "#b08a9a", codeBg: "#fbe9f0",
			success: "#3fa776", warning: "#d9921c", danger: "#d93a5b",
		},
	},
	{
		...base,
		id: "abyss",
		name: "Abyss",
		author: "Orivel",
		dark: true,
		radius: 12,
		nickSaturation: 60,
		nickLightness: 70,
		wallpaper: "linear-gradient(160deg, #031a2b 0%, #04263a 45%, #072f3f 100%)",
		wallpaperDim: 0,
		colors: {
			bg: "#06202f", bgSidebar: "#041723", bgElevated: "#0a2a3d", bgInput: "#0b2d40", bgHover: "#0b2a3b", bgActive: "#0f3d55",
			border: "#103447", text: "#e2f5ff", textMuted: "#9cc3d6", textFaint: "#5d8599", link: "#5ee6d6",
			accent: "#2ec4b6", accentText: "#041723", mentionBg: "#123c46", mentionBorder: "#2ec4b6", unread: "#3d6577", highlightBadge: "#ff6b6b",
			selfBubble: "#0f4553", otherBubble: "#0b2d40", eventText: "#5d8599", codeBg: "#041723",
			success: "#2ec4b6", warning: "#ffd166", danger: "#ff6b6b",
		},
	},
	{
		...base,
		id: "synthwave",
		name: "Synthwave",
		author: "Orivel",
		dark: true,
		radius: 14,
		nickSaturation: 95,
		nickLightness: 70,
		wallpaper: "radial-gradient(ellipse at 50% 120%, #ff2e97 0%, rgba(255,46,151,0) 55%), linear-gradient(180deg, #120428 0%, #2b0b45 60%, #3d0d4f 100%)",
		wallpaperDim: 0,
		blur: 8,
		colors: {
			bg: "#1a0933cc", bgSidebar: "#11052299", bgElevated: "#24104aee", bgInput: "#2a1252cc", bgHover: "#2e155799", bgActive: "#4a1f7acc",
			border: "#4a2378", text: "#fdf0ff", textMuted: "#d3b4f0", textFaint: "#9471b8", link: "#36f9f6",
			accent: "#ff2e97", accentText: "#ffffff", mentionBg: "#5a1650aa", mentionBorder: "#36f9f6", unread: "#7d4dad", highlightBadge: "#ff2e97",
			selfBubble: "#6a1b6bcc", otherBubble: "#2a1252cc", eventText: "#9471b8", codeBg: "#110522",
			success: "#72f1b8", warning: "#fede5d", danger: "#fe4450",
		},
		customCSS: ".sidebar-brand { text-shadow: 0 0 12px #ff2e97; }",
	},
	{
		...base,
		id: "paper",
		name: "Paper",
		author: "Orivel",
		dark: false,
		radius: 4,
		fontUi: FONT_UI[3].value,
		fontSize: 16,
		nickSaturation: 35,
		nickLightness: 35,
		colors: {
			bg: "#f7f3ea", bgSidebar: "#efe9dc", bgElevated: "#fbf8f1", bgInput: "#efe9dc", bgHover: "#ebe4d4", bgActive: "#e0d7c2",
			border: "#ddd3bf", text: "#2b2721", textMuted: "#5e574b", textFaint: "#968d7c", link: "#8a4b14",
			accent: "#3d3a33", accentText: "#f7f3ea", mentionBg: "#f4e3b8", mentionBorder: "#b8860b", unread: "#a79d89", highlightBadge: "#b33a3a",
			selfBubble: "#e8e0cd", otherBubble: "#f0eadc", eventText: "#968d7c", codeBg: "#ebe4d4",
			success: "#4e7d3a", warning: "#a8761a", danger: "#b33a3a",
		},
	},
	{
		...base,
		id: "contrast",
		name: "High Contrast",
		author: "Orivel",
		dark: true,
		radius: 6,
		fontSize: 16,
		nickSaturation: 100,
		nickLightness: 75,
		colors: {
			bg: "#000000", bgSidebar: "#000000", bgElevated: "#0a0a0a", bgInput: "#000000", bgHover: "#1a1a1a", bgActive: "#333333",
			border: "#ffffff", text: "#ffffff", textMuted: "#f0f0f0", textFaint: "#cfcfcf", link: "#66d9ff",
			accent: "#ffe600", accentText: "#000000", mentionBg: "#3a3300", mentionBorder: "#ffe600", unread: "#ffffff", highlightBadge: "#ff3b3b",
			selfBubble: "#002a4d", otherBubble: "#141414", eventText: "#cfcfcf", codeBg: "#141414",
			success: "#00ff7f", warning: "#ffe600", danger: "#ff3b3b",
		},
	},
];

const kebab = (s) => s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

export function normalizeTheme(t) {
	const fallback = t?.dark === false ? BUILTIN_THEMES[1] : BUILTIN_THEMES[0];
	return { ...base, ...fallback, ...t, colors: { ...fallback.colors, ...(t?.colors || {}) } };
}

// Theme files are shared between people, and everything below ends up inside a <style> element, so a
// value must never be able to close the declaration and add rules of its own (custom CSS is the only
// place for that, and it's sanitised separately).
/** A font list: family names, quotes, commas and spaces only. */
export function safeFont(v, fallback) {
	return typeof v === "string" && v.length <= 300 && /^[\p{L}\p{N} ,'"._-]+$/u.test(v) && v.trim() ? v.trim() : fallback;
}
/** #hex, rgb()/hsl() with plain numbers, or a colour keyword. */
export function safeColor(v) {
	return typeof v === "string" && /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d.,%\s/]+\)|[a-z]{3,20})$/i.test(v.trim()) ? v.trim() : null;
}
/** Gradients only: no url(), nothing that ends the declaration, and brackets that balance. */
function safeGradient(w) {
	if (w.length > 2000 || !/^[a-z0-9#%.,\s()/+-]+$/i.test(w) || /url\s*\(/i.test(w)) return false;
	let depth = 0;
	for (const c of w) if ((depth += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) return false;
	return depth === 0;
}
const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);

/** Build the CSS for a theme. */
export function themeToCSS(theme, { allowCustomCSS = true } = {}) {
	const t = normalizeTheme(theme);
	const fb = normalizeTheme({ dark: t.dark });
	const vars = Object.entries(t.colors)
		.filter(([k]) => /^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(k))
		.map(([k, v]) => [k, safeColor(v) ?? (fb.colors[k] && safeColor(fb.colors[k]))])
		.filter(([, v]) => v)
		.map(([k, v]) => `--${kebab(k)}: ${v};`);
	// The number on a count badge: white, or black on a light badge (High Contrast's unread badge is white,
	// so its numbers didn't show at all: just a white dot)
	for (const [key, name] of [["unread", "--unread-text"], ["highlightBadge", "--highlight-badge-text"]]) {
		const bg = safeColor(t.colors?.[key]);
		if (bg && /^#[0-9a-f]{3,8}$/i.test(bg)) vars.push(`${name}: ${contrast(bg, "#ffffff") >= contrast(bg, "#000000") ? "#ffffff" : "#000000"};`);
	}
	const radius = num(t.radius, 0, 40, base.radius);
	vars.push(`--radius: ${radius}px;`);
	vars.push(`--radius-sm: ${Math.round(radius * 0.6)}px;`);
	vars.push(`--font-size: ${num(t.fontSize, 8, 32, base.fontSize)}px;`);
	vars.push(`--font-ui: ${safeFont(t.fontUi, base.fontUi)};`);
	vars.push(`--font-mono: ${safeFont(t.fontMono, base.fontMono)};`);
	vars.push(`--nick-s: ${num(t.nickSaturation, 0, 100, base.nickSaturation)}%;`);
	vars.push(`--nick-l: ${num(t.nickLightness, 0, 100, base.nickLightness)}%;`);
	vars.push(`--blur: ${num(t.blur, 0, 40, 0)}px;`);
	vars.push(`--color-scheme: ${t.dark ? "dark" : "light"};`);
	let wallpaper = "none";
	if (typeof t.wallpaper === "string" && t.wallpaper.trim()) {
		const w = t.wallpaper.trim();
		if (/^https?:\/\//.test(w)) wallpaper = wallpaperUrl(w.replace(/[\x00-\x1f\x7f]/g, ""));
		else if (/^((repeating-)?(linear|radial|conic)-gradient\(.*\)\s*,?\s*)+$/.test(w) && safeGradient(w)) wallpaper = w;
	}
	vars.push(`--wallpaper: ${wallpaper};`);
	vars.push(`--wallpaper-dim: ${num(t.wallpaperDim, 0, 100, 0) / 100};`);
	let css = `:root{${vars.join("")}color-scheme:${t.dark ? "dark" : "light"};}`;
	const side = Object.entries(SIDEBAR_VARS).flatMap(([k, names]) => {
		const v = t.colors?.[k] && safeColor(t.colors[k]);
		return v ? names.map((n) => `${n}: ${v};`) : [];
	});
	// color too: the sidebar inherits the page's text colour as a value, which the new --text wouldn't change
	// The member list and the window bar share the sidebar's background but keep the main text colours, so with a
	// sidebar of its own they follow the chat instead (The Lounge: dark channel list, white member list).
	if (side.length) css += `\n.sidebar{${side.join("")}${t.colors.sidebarText && safeColor(t.colors.sidebarText) ? "color: var(--text);" : ""}}`
		+ "\n.members,.win-bar{background:var(--bg);}.members .avatar .presence{border-color:var(--bg);}";
	if (allowCustomCSS && t.customCSS) css += "\n" + sanitizeCSS(t.customCSS);
	return css;
}

const cssEscape = (s) => s.replace(/["'\\<>(){};\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"));

// A remote wallpaper goes through Orivel's image proxy, like custom CSS's url()s are stripped: otherwise
// whoever shared the theme sees every viewer's IP each time a page loads. /img needs a session, so the
// sign-in page simply shows no wallpaper.
function wallpaperUrl(w) {
	const origin = typeof location !== "undefined" ? location.origin : null;
	try {
		return `url("${cssEscape(origin && w.startsWith(origin + "/") ? w : "/img?url=" + encodeURIComponent(w))}")`;
	} catch {
		return "none"; // a lone surrogate makes encodeURIComponent throw
	}
}

/** Custom CSS can't load remote resources (avoids tracking pixels in shared themes). */
export function sanitizeCSS(css) {
	return String(css)
		.replace(/@import[^;]*;?/gi, "")
		.replace(/url\(\s*(['"]?)(?!data:)[^)]*\1\s*\)/gi, "none")
		.replace(/<\/style/gi, "");
}

let styleEl;
export function applyTheme(theme, opts) {
	const css = themeToCSS(theme, opts);
	if (!styleEl) {
		styleEl = document.createElement("style");
		styleEl.id = "orivel-theme";
		document.head.appendChild(styleEl);
	}
	styleEl.textContent = css;
	document.getElementById("orivel-theme-boot")?.remove();
	const t = normalizeTheme(theme);
	document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.colors.bgSidebar.slice(0, 7));
	try {
		localStorage.setItem("orivel.themeCSS", css);
	} catch {}
}

// ---------- colour helpers (used by the editor) ----------

export function hexToRgb(hex) {
	const h = hex.replace("#", "");
	const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
	const n = parseInt(full, 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex([r, g, b]) {
	return "#" + [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("");
}
function luminance(hex) {
	const [r, g, b] = hexToRgb(hex).map((v) => {
		v /= 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
	try {
		const l1 = luminance(a);
		const l2 = luminance(b);
		return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
	} catch {
		return 21;
	}
}
function hsl(h, s, l) {
	s /= 100;
	l /= 100;
	const k = (n) => (n + h / 30) % 12;
	const a = s * Math.min(l, 1 - l);
	const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
	return rgbToHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

/** Generate a complete palette from a single hue — the "✨ Generate" button in the editor. */
export function generatePalette(hue, dark = true) {
	const H = hue;
	const c = dark
		? {
				bg: hsl(H, 18, 10), bgSidebar: hsl(H, 20, 7), bgElevated: hsl(H, 18, 14), bgInput: hsl(H, 18, 15), bgHover: hsl(H, 18, 14), bgActive: hsl(H, 25, 22),
				border: hsl(H, 16, 18), text: hsl(H, 20, 93), textMuted: hsl(H, 14, 70), textFaint: hsl(H, 10, 48), link: hsl((H + 30) % 360, 80, 72),
				accent: hsl(H, 85, 66), accentText: hsl(H, 30, 8), mentionBg: hsl(H, 35, 20), mentionBorder: hsl(H, 85, 66), unread: hsl(H, 14, 40), highlightBadge: hsl(350, 85, 62),
				selfBubble: hsl(H, 40, 24), otherBubble: hsl(H, 18, 15), eventText: hsl(H, 10, 50), codeBg: hsl(H, 20, 7),
				success: hsl(150, 60, 55), warning: hsl(40, 90, 60), danger: hsl(355, 85, 63),
			}
		: {
				bg: hsl(H, 30, 99), bgSidebar: hsl(H, 30, 95), bgElevated: "#ffffff", bgInput: hsl(H, 30, 95), bgHover: hsl(H, 30, 93), bgActive: hsl(H, 60, 89),
				border: hsl(H, 20, 87), text: hsl(H, 25, 14), textMuted: hsl(H, 12, 38), textFaint: hsl(H, 10, 58), link: hsl((H + 30) % 360, 70, 40),
				accent: hsl(H, 75, 50), accentText: "#ffffff", mentionBg: hsl(45, 100, 92), mentionBorder: hsl(40, 85, 55), unread: hsl(H, 10, 60), highlightBadge: hsl(350, 75, 52),
				selfBubble: hsl(H, 70, 93), otherBubble: hsl(H, 20, 95), eventText: hsl(H, 10, 58), codeBg: hsl(H, 20, 95),
				success: hsl(150, 65, 35), warning: hsl(38, 85, 42), danger: hsl(355, 70, 50),
			};
	return c;
}

export function slugify(s) {
	return String(s || "theme").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "theme";
}
