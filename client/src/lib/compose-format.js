// Putting mIRC formatting into the message box: the colour panel and its buttons (Composer.vue).
import { IRC_COLORS } from "./format.js";

export const FORMAT = { bold: "\x02", italic: "\x1D", underline: "\x1F", reset: "\x0F" };

// The 16 standard mIRC colours, by number (mirc.com/colors.html)
export const COLOR_NAMES = ["White", "Black", "Navy", "Green", "Red", "Maroon", "Purple", "Orange", "Yellow", "Lime", "Teal", "Cyan", "Blue", "Pink", "Grey", "Light grey"];

const two = (n) => String(n).padStart(2, "0");

/** Always two digits, so text starting with a number ("5 apples") isn't read as part of the colour. */
export function colorCode(fg, bg = null) {
	return "\x03" + two(fg) + (bg == null ? "" : "," + two(bg));
}

/** A text colour that reads on this background colour: black on light ones, white on dark. */
export function textOn(bg) {
	const hex = IRC_COLORS[bg] || "#000000";
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
	return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? 1 : 0;
}

// Two toggles that change nothing: keep a following "5" or ",5" from being read as a colour number.
const GUARD = "\x02\x02";

/**
 * Formatting around the selection, or at the cursor when nothing is selected (what you type next gets it,
 * as in mIRC). `close` ends it after a selection. Returns the new text and selection.
 */
export function applyFormat(text, start, end, open, close = "") {
	const before = text.slice(0, start);
	const sel = text.slice(start, end);
	const after = text.slice(end);
	const next = sel || after;
	if (open.startsWith("\x03") && !open.includes(",") && /^,\d/.test(next)) open += GUARD;
	if (!sel) return { text: before + open + after, start: start + open.length, end: start + open.length };
	if (close === "\x03" && /^[\d,]/.test(after)) close += GUARD;
	return { text: before + open + sel + close + after, start: start + open.length, end: start + open.length + sel.length };
}

/** Does the text carry any formatting codes (then the box shows a preview)? */
export const hasFormatting = (t) => /[\x02\x03\x04\x0f\x11\x16\x1d\x1e\x1f]/.test(t);
