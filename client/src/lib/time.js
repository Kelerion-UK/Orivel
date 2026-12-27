import { t as tr, tn, i18n } from "./i18n.js";
import { state } from "../store.js";

export function formatTime(t) {
	const d = new Date(t);
	const h12 = state.prefs.timeFormat === "12";
	return d.toLocaleTimeString(undefined, {
		hour: h12 ? "numeric" : "2-digit",
		minute: "2-digit",
		second: state.prefs.showSeconds ? "2-digit" : undefined,
		hour12: h12,
	});
}

export function formatDay(t) {
	const d = new Date(t);
	const today = new Date();
	const yest = new Date(Date.now() - 86400_000);
	if (d.toDateString() === today.toDateString()) return tr("Today");
	if (d.toDateString() === yest.toDateString()) return tr("Yesterday");
	return d.toLocaleDateString(i18n.lang, { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export function formatFull(t) {
	return new Date(t).toLocaleString(i18n.lang);
}

export function relative(t) {
	const s = Math.round((Date.now() - t) / 1000);
	if (s < 60) return tr("just now");
	// The browser knows how to say "5 minutes ago" in every language
	const rtf = new Intl.RelativeTimeFormat(i18n.lang, { numeric: "auto", style: "short" });
	if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
	if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
	return rtf.format(-Math.round(s / 86400), "day");
}

/** 93784 → "1 day, 2 hours, 3 minutes, 4 seconds" (largest units first; zero units left out). */
// most: keep only that many of the largest units (a hover card has no room for "30 days, 10 hours, 3 minutes, 12 seconds")
export function formatDuration(seconds, most = 4) {
	let s = Math.max(0, Math.floor(Number(seconds) || 0));
	const parts = [];
	const units = [
		[86400, (v) => tn(v, "{n} day", "{n} days")],
		[3600, (v) => tn(v, "{n} hour", "{n} hours")],
		[60, (v) => tn(v, "{n} minute", "{n} minutes")],
		[1, (v) => tn(v, "{n} second", "{n} seconds")],
	];
	let left = most; // units still allowed, counted from the first non-zero one: "1 day" rather than "1 day, 5 minutes"
	for (const [n, say] of units) {
		const v = Math.floor(s / n);
		s -= v * n;
		if (left < most || v) left--;
		if (v && left >= 0) parts.push(say(v));
	}
	return parts.join(", ") || tn(0, "{n} second", "{n} seconds");
}
