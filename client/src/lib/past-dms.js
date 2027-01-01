// The list of everyone you've had direct messages with (PastDMs.vue): filtering and sorting.
const KEYS = { name: (r) => r.name.toLowerCase(), last: (r) => r.last, first: (r) => r.first, count: (r) => r.count };

/** Rows whose nick contains `q`, sorted by one column. `desc`: newest, largest or Z first. */
export function pickDMs(rows, { q = "", by = "last", desc = true } = {}) {
	const s = q.trim().toLowerCase();
	const key = KEYS[by] || KEYS.last;
	const dir = desc ? -1 : 1;
	return rows
		.filter((r) => !s || r.name.toLowerCase().includes(s))
		.sort((a, b) => {
			const [x, y] = [key(a), key(b)];
			return x < y ? -dir : x > y ? dir : b.last - a.last;
		});
}
