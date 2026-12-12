// Your own profile (avatar, colour, display name…) as the chat shows it. Settings reads it from the saved profile
// the server sends with the network; the chat read it from the page's table of users, which could lack your own
// entry or hold it without the profile (so Settings had the avatar and colour and the chat didn't). Where the
// table has nothing, the saved profile fills in. What IRC reported for you wins.

/** `own`: the saved profile ({avatar, color, …}); `origin`: this page's origin, so only our own uploads are used as an image. */
export function withSelfProfile(user, nick, own, origin = "") {
	if (!own || typeof own !== "object" || !Object.keys(own).length) return user;
	const meta = { ...own, ...(user?.meta || {}) };
	let avatar = user?.avatar || null;
	if (!avatar && typeof meta.avatar === "string") {
		if (meta.avatar.startsWith("/uploads/")) avatar = meta.avatar;
		else if (origin && meta.avatar.startsWith(origin + "/uploads/")) avatar = meta.avatar.slice(origin.length);
	}
	if (user && avatar === user.avatar && Object.keys(meta).length === Object.keys(user.meta || {}).length) return user;
	return { nick, ...(user || {}), meta, avatar, self: true };
}

/**
 * The address to try the `n`th time (n = 0: as given). Chrome keeps a failed image load for the life of the tab and
 * on a normal refresh reuses images it already has, so asking again for the same address never reached the server.
 * Only this server's own addresses (starting with "/") get the extra part; anyone else's image is left alone.
 */
export function retryUrl(url, n) {
	if (!url || !n || !url.startsWith("/") || url.startsWith("//")) return url;
	return url + (url.includes("?") ? "&" : "?") + "r=" + n;
}
