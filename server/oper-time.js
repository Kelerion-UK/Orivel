// CTCP TIME is answered in UTC (the person's time zone isn't given away). An
// IRC operator who asks gets this window's local time instead. The server decides who is an operator with a
// WHOIS of the asker (313, "is an IRC Operator"), so it can't be claimed by a nick or a name. The WHOIS and the
// reply are ordinary IRC traffic: they show in the raw log. Guests never answer this way.

const WAIT_MS = 3000;

export function localTime(tz, date = new Date()) {
	try {
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" })
				.formatToParts(date)
				.map((p) => [p.type, p.value]),
		);
		return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year} ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName} (${tz})`;
	} catch {
		return null; // not a real time zone name
	}
}

export async function operTimeText({ net, nick }) {
	const session = net.session;
	if (!session || session.guest || !session.browserTz || !net.conn?.registered) return null;
	const text = localTime(session.browserTz);
	if (!text) return null;
	const key = net.fold(nick);
	const user = net.getUser(nick, true);
	user.oper = false; // only this WHOIS may say so
	net.silentWhois.add(key);
	net.conn.raw("WHOIS", [nick, nick]);
	const end = Date.now() + WAIT_MS;
	while (net.silentWhois.has(key) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
	if (net.silentWhois.delete(key)) return null; // no answer in time: the usual reply
	return user.oper ? text : null;
}
