// irc:// and ircs:// links: irc[s]://host[:port]/[channel][?key] (IANA's template; draft-butcher-irc-url for
// "?key=" and ",isuser"). Nothing here connects or joins by itself: the app asks, or fills in a form for you.
export function parseIrcUrl(href) {
	const m = /^(ircs?):\/\/(?:[^/?#@]*@)?(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?(?:\/([^?]*))?(?:\?.*)?$/i.exec(String(href || "").trim());
	if (!m) return null;
	const tls = m[1].toLowerCase() === "ircs";
	const port = m[3] ? Number(m[3]) : tls ? 6697 : 6667;
	if (port < 1 || port > 65535) return null;
	let path = m[4] || "";
	try {
		path = decodeURIComponent(path);
	} catch {
		return null;
	}
	const [name, ...flags] = path.split(",");
	if (/[\s\x00-\x1f]/.test(name) || name.length > 100) return null;
	const user = flags.some((f) => /^(isuser|isnick)$/i.test(f));
	return {
		host: m[2].replace(/^\[|\]$/g, "").toLowerCase(),
		port,
		tls,
		nick: user && name ? name : null,
		channel: !user && name ? (/^[#&+!]/.test(name) ? name : "#" + name) : null,
	};
}
