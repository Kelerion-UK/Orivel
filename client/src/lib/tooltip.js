// Tooltips: anything with a title="…" shows it in an Orivel-styled bubble after a short pause, instead
// of the browser's own (which waits about a second and is easy to miss). Nothing needs changing in the
// components: the title is moved to data-tip while hovered (so the browser doesn't show its own as
// well), and kept as aria-label when the element has no other name, for screen readers.
// Touch input is ignored: there's no hover on a touch screen (a touch laptop's mouse still gets them).

import { emojiName } from "./emoji.js";

const DELAY = 350;
let tip = null;
let current = null;
let timer = null;

function bubble() {
	if (!tip) {
		tip = document.createElement("div");
		tip.className = "orivel-tip";
		tip.setAttribute("role", "tooltip");
		document.body.appendChild(tip);
	}
	return tip;
}

function textOf(el) {
	const t = el.getAttribute("title");
	if (t != null) {
		// take it over (Vue may set it again on the next render; we take it again then)
		el.setAttribute("data-tip", t);
		el.removeAttribute("title");
		if (!el.hasAttribute("aria-label") && !el.textContent.trim()) el.setAttribute("aria-label", t);
	}
	return el.getAttribute("data-tip") || "";
}

function place(el) {
	const b = bubble();
	const r = el.getBoundingClientRect();
	const w = b.offsetWidth;
	const h = b.offsetHeight;
	let left = r.left + r.width / 2 - w / 2;
	left = Math.max(6, Math.min(left, innerWidth - w - 6));
	let top = r.bottom + 6;
	if (top + h > innerHeight - 6) top = r.top - h - 6; // no room below: above
	b.style.left = left + "px";
	b.style.top = Math.max(6, top) + "px";
}

function show(el) {
	let text = textOf(el);
	// An emoji (data-emoji): its name first, then any tooltip it already had (e.g. who reacted).
	// The first one loads the names, then shows.
	const emoji = el.getAttribute("data-emoji");
	if (emoji) {
		const name = emojiName(emoji);
		if (name && typeof name.then === "function") return void name.then(() => current === el && show(el));
		if (name) text = text ? `${name} — ${text}` : name;
	}
	if (!text || !el.isConnected) return;
	const b = bubble();
	b.textContent = text;
	b.classList.add("on");
	place(el);
}

export function hideTip() {
	clearTimeout(timer);
	timer = null;
	current = null;
	tip?.classList.remove("on");
}

export function installTooltips() {
	if (typeof window === "undefined") return;
	document.addEventListener(
		"pointerover",
		(e) => {
			if (e.pointerType === "touch") return; // no hover on a touch screen
			const el = e.target.closest?.("[title], [data-tip], [data-emoji]");
			if (el === current) return;
			hideTip();
			if (!el) return;
			current = el;
			textOf(el); // stop the browser's own tooltip straight away
			timer = setTimeout(() => current === el && show(el), DELAY);
		},
		true,
	);
	document.addEventListener(
		"pointerout",
		(e) => {
			if (current && !current.contains(e.relatedTarget)) hideTip();
		},
		true,
	);
	for (const ev of ["pointerdown", "keydown", "wheel", "blur", "dragstart"]) window.addEventListener(ev, hideTip, true);
}
