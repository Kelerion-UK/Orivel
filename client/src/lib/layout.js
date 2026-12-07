// Window layouts (Settings → Appearance → Layout): one conversation at a time, tiled panes, or
// floating windows. Kept per device in localStorage. No store import here (the store imports this).
//
// Tiled: a tree. A leaf is { id, bufId }; a split is { id, dir: "row" | "col", ratio, a, b } where
// "row" puts a left of b and "col" puts a above b, and ratio is a's share.
// Floating: a list of windows { bufId, x, y, w, h, z, min, max } in pixels inside the chat area.
import { reactive } from "vue";

const KEY = "orivel.layout";
let seq = 0;
const nid = () => "p" + Date.now().toString(36) + (seq++).toString(36);

function load() {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) || "{}");
		return {
			tree: validNode(v.tree) ? v.tree : null,
			focus: typeof v.focus === "string" ? v.focus : null,
			wins: Array.isArray(v.wins) ? v.wins.filter((w) => w && typeof w.bufId === "string" && [w.x, w.y, w.w, w.h].every(Number.isFinite)).slice(0, 30) : [],
			z: Number.isFinite(v.z) ? v.z : 1,
		};
	} catch {
		return { tree: null, focus: null, wins: [], z: 1 };
	}
}
function validNode(n, depth = 0) {
	if (!n || typeof n !== "object" || depth > 12 || typeof n.id !== "string") return false;
	if ("bufId" in n) return typeof n.bufId === "string";
	return (n.dir === "row" || n.dir === "col") && Number.isFinite(n.ratio) && validNode(n.a, depth + 1) && validNode(n.b, depth + 1);
}

export const layout = reactive(load());

export function saveLayout() {
	try {
		localStorage.setItem(KEY, JSON.stringify({ tree: layout.tree, focus: layout.focus, wins: layout.wins, z: layout.z }));
	} catch {}
}

// ---------- tiled ----------

export function leaves(node = layout.tree, out = []) {
	if (!node) return out;
	if ("bufId" in node) out.push(node);
	else {
		leaves(node.a, out);
		leaves(node.b, out);
	}
	return out;
}

/** Replace `target` (by id) with `repl` (or remove it when repl is null, collapsing its parent). */
function replaceNode(node, targetId, repl) {
	if (!node) return null;
	if (node.id === targetId) return repl;
	if ("bufId" in node) return node;
	const a = replaceNode(node.a, targetId, repl);
	const b = replaceNode(node.b, targetId, repl);
	if (!a) return b;
	if (!b) return a;
	if (a === node.a && b === node.b) return node;
	return { ...node, a, b };
}

/** Make sure there's a tree, starting from the open conversation. */
export function ensureTree(bufId) {
	if (!layout.tree && bufId) {
		layout.tree = { id: nid(), bufId };
		layout.focus = layout.tree.id;
	}
	if (layout.tree && !leaves().some((l) => l.id === layout.focus)) layout.focus = leaves()[0]?.id || null;
}

export const focusedLeaf = () => leaves().find((l) => l.id === layout.focus) || null;

/** Show bufId in the focused pane (or just focus the pane that already shows it). */
export function showInPane(bufId) {
	ensureTree(bufId);
	const there = leaves().find((l) => l.bufId === bufId);
	const f0 = focusedLeaf();
	if (f0 && !f0.bufId && there) {
		// an empty pane waiting for a conversation: move it there
		layout.tree = replaceNode(layout.tree, there.id, null);
		layout.tree = replaceNode(layout.tree, f0.id, { ...f0, bufId });
		layout.focus = f0.id;
	} else if (there) layout.focus = there.id;
	else {
		const f = focusedLeaf();
		if (f) layout.tree = replaceNode(layout.tree, f.id, { ...f, bufId });
	}
	saveLayout();
}

/** Drop bufId on a pane's edge: split that pane, the new one on that side. Moves it if it's shown elsewhere. */
export function splitPane(leafId, side, bufId) {
	const existing = leaves().find((l) => l.bufId === bufId);
	if (existing?.id === leafId) return;
	if (existing) layout.tree = replaceNode(layout.tree, existing.id, null);
	const target = leaves().find((l) => l.id === leafId);
	if (!target) return showInPane(bufId);
	const fresh = { id: nid(), bufId };
	const dir = side === "left" || side === "right" ? "row" : "col";
	const first = side === "left" || side === "top";
	layout.tree = replaceNode(layout.tree, leafId, { id: nid(), dir, ratio: 0.5, a: first ? fresh : target, b: first ? target : fresh });
	layout.focus = fresh.id;
	saveLayout();
}

/** Drop on the middle of a pane: show it there (swapping, if it's in another pane). */
export function placeInPane(leafId, bufId) {
	const target = leaves().find((l) => l.id === leafId);
	if (!target || target.bufId === bufId) return;
	const other = leaves().find((l) => l.bufId === bufId);
	if (other) layout.tree = replaceNode(layout.tree, other.id, { ...other, bufId: target.bufId });
	layout.tree = replaceNode(layout.tree, leafId, { ...target, bufId });
	layout.focus = leafId;
	saveLayout();
}

export function closePane(leafId) {
	if (leaves().length < 2) return;
	layout.tree = replaceNode(layout.tree, leafId, null);
	if (layout.focus === leafId) layout.focus = leaves()[0]?.id || null;
	saveLayout();
}

export function setRatio(splitId, ratio) {
	const walk = (n) => {
		if (!n || "bufId" in n) return;
		if (n.id === splitId) n.ratio = Math.min(0.85, Math.max(0.15, ratio));
		else {
			walk(n.a);
			walk(n.b);
		}
	};
	walk(layout.tree);
}

// ---------- floating ----------

const MIN_W = 320;
const MIN_H = 220;

export const topWindow = () => layout.wins.filter((w) => !w.min).reduce((top, w) => (!top || w.z > top.z ? w : top), null);

/** Open (or bring back) bufId's window; a new one cascades from the last, or opens at `at`. */
export function openWindow(bufId, area, at = null) {
	let w = layout.wins.find((x) => x.bufId === bufId);
	if (!w) {
		const W = area?.width || 900;
		const H = area?.height || 600;
		const w0 = Math.max(MIN_W, Math.round(W * 0.55));
		const h0 = Math.max(MIN_H, Math.round(H * 0.7));
		const n = layout.wins.length % 8;
		const x = at ? at.x - 40 : 24 + n * 28;
		const y = at ? at.y - 16 : 16 + n * 28;
		w = { bufId, x, y, w: w0, h: h0, z: 0, min: false, max: false };
		layout.wins.push(w);
		w = layout.wins[layout.wins.length - 1];
		clampWindow(w, area);
	}
	w.min = false;
	raiseWindow(w);
	saveLayout();
	return w;
}

export function raiseWindow(w) {
	if (w.z !== layout.z) w.z = ++layout.z;
}

export function closeWindow(bufId) {
	layout.wins = layout.wins.filter((w) => w.bufId !== bufId);
	saveLayout();
}

/** Keep a window inside the area: at least its title bar reachable, never bigger than the area. */
export function clampWindow(w, area) {
	if (!area?.width) return;
	w.w = Math.max(MIN_W, Math.min(w.w, area.width));
	w.h = Math.max(MIN_H, Math.min(w.h, area.height));
	w.x = Math.max(0, Math.min(w.x, area.width - w.w));
	w.y = Math.max(0, Math.min(w.y, area.height - w.h));
}

export const MIN_SIZE = { w: MIN_W, h: MIN_H };

/** Forget panes and windows whose conversation was closed. */
export function pruneLayout(exists) {
	let changed = false;
	for (const l of leaves()) {
		if (l.bufId && !exists(l.bufId)) {
			layout.tree = replaceNode(layout.tree, l.id, null);
			changed = true;
		}
	}
	const keep = layout.wins.filter((w) => exists(w.bufId));
	if (keep.length !== layout.wins.length) {
		layout.wins = keep;
		changed = true;
	}
	if (changed) {
		if (!leaves().some((l) => l.id === layout.focus)) layout.focus = leaves()[0]?.id || null;
		saveLayout();
	}
}
