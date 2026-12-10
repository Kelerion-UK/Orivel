// Quiet hours: no sounds, pop-ups or pushes between two times of day. Shared with the browser, so no Node APIs.

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function normalizeQuiet(q) {
	const o = q && typeof q === "object" ? q : {};
	let tz = typeof o.tz === "string" ? o.tz.slice(0, 64) : "";
	try {
		if (tz) new Intl.DateTimeFormat("en-GB", { timeZone: tz });
	} catch {
		tz = "";
	}
	return { on: o.on === true, from: TIME.test(o.from) ? o.from : "22:00", to: TIME.test(o.to) ? o.to : "07:00", tz };
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Is `date` inside the quiet hours, by the clock in time zone `tz` (none: this machine's)? */
export function isQuiet(q, date = new Date(), tz = q?.tz) {
	if (!q?.on || q.from === q.to) return false;
	const now = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(tz ? { timeZone: tz } : {}) }).format(date);
	const t = minutes(now);
	const from = minutes(q.from);
	const to = minutes(q.to);
	return from < to ? t >= from && t < to : t >= from || t < to; // over midnight
}
