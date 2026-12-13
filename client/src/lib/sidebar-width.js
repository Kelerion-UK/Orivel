/** The left panel's width in px: 0 (the default width) or 200–520. */
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 520;
export function clampSidebar(v) {
	const n = Math.round(Number(v));
	return Number.isFinite(n) && n > 0 ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, n)) : 0;
}
