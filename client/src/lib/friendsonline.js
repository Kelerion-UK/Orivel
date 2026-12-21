/** The friends who weren't around in the list before and are now. No list before (just loaded or reconnected): nobody. */
export function cameOnline(before, after) {
	if (!before?.friends || !after?.friends) return [];
	const was = new Map(before.friends.map((f) => [f.name.toLowerCase(), f.state]));
	return after.friends.filter((f) => f.state !== "off" && was.get(f.name.toLowerCase()) === "off");
}
