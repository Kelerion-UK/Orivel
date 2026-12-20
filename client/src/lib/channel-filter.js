// The "Join a channel" window: one box both filters the server's list and names the channel to join.
import { fold, stripFormatting } from "./format.js";

/** Folded once per list: networks can list 10,000 channels, too many to fold again on every key press. */
export function indexChannels(list) {
	return (list || []).map((c) => {
		const topic = stripFormatting(c.topic);
		const name = fold(c.name);
		return { c: { ...c, topic }, name, bare: name.replace(/^[#&+!]+/, ""), topic: fold(topic) };
	});
}

/** Names starting with the text come first, then names containing it, then topics. Order is kept within each. */
export function filterChannels(index, text) {
	const f = fold(text).trim();
	if (!f) return index.map((x) => x.c);
	const groups = [[], [], []];
	for (const x of index) {
		const g = x.name.startsWith(f) || x.bare.startsWith(f) ? 0 : x.name.includes(f) ? 1 : x.topic.includes(f) ? 2 : -1;
		if (g >= 0) groups[g].push(x.c);
	}
	return groups.flat();
}
