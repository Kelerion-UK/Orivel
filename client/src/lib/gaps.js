// A window normally holds one unbroken run of messages. Jumping to an old one (a search result, a quoted line)
// loads the lines around it, which leaves a gap before the recent ones. A gap is remembered as the id of the
// message just after it, so the window can say so there and fill it in as you scroll.

/**
 * Put `found` (an unbroken run from the history, oldest first) into `list`. `start` / `end`: nothing is missing
 * before its first / after its last message. Changes `gaps` (a Set of ids) and returns the new list.
 */
export function mergeRun(list, found, gaps, { start = false, end = false } = {}) {
	if (!found.length) return list;
	const had = new Set(list.map((m) => m.id));
	const run = new Set(found.map((m) => m.id));
	const out = [...list, ...found.filter((m) => !had.has(m.id))].sort((a, b) => a.time - b.time);
	const first = out.findIndex((m) => run.has(m.id));
	const last = out.findLastIndex((m) => run.has(m.id));
	for (let i = first + 1; i <= last; i++) gaps.delete(out[i].id);
	// Messages already here keep the neighbours they had
	if (start) gaps.delete(out[first].id);
	else if (first > 0 && !had.has(out[first].id)) gaps.add(out[first].id);
	const next = out[last + 1];
	if (next && end) gaps.delete(next.id);
	else if (next && !had.has(out[last].id)) gaps.add(next.id);
	return out;
}
