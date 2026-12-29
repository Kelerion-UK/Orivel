import { stripFormatting } from "./format.js";
import { isQuiet } from "../../../server/quiet.js";

let state;
export function bindNotifyState(s) {
	state = s;
}

// Browsers start an AudioContext "suspended" when it's made before the page has had a click or key
// press, and never resume it by themselves: every ping after that is silent until a reload. So make it
// (or wake it) on the first gesture, and ask it to resume before each ping as well.
let audioCtx;
export const LEAD_IN = 0.3; // seconds
function audio() {
	audioCtx = audioCtx || new AudioContext();
	if (audioCtx.state !== "running") audioCtx.resume?.().catch(() => {});
	return audioCtx;
}

/** Called from user gestures (click, key press) until the sound is unlocked; then the listeners go. */
export function unlockAudio() {
	try {
		return audio().state === "running";
	} catch {
		return false;
	}
}

export function installAudioUnlock(target = window) {
	const events = ["pointerdown", "keydown", "touchend"];
	const off = () => events.forEach((e) => target.removeEventListener(e, on, true));
	const on = () => {
		if (unlockAudio()) off();
	};
	events.forEach((e) => target.addEventListener(e, on, true));
	return off;
}

export function playPing() {
	try {
		const audioCtx = audio();
		// Headsets, HDMI audio and power-saving sound cards switch off after a few minutes of silence and
		// swallow the first fraction of a second when woken, which was the whole ping. So the tone comes
		// after an inaudible lead-in (not digital silence, which some devices ignore).
		const t0 = audioCtx.currentTime;
		const t = t0 + LEAD_IN;
		const o = audioCtx.createOscillator();
		const g = audioCtx.createGain();
		o.type = "sine";
		o.frequency.setValueAtTime(880, t0);
		o.frequency.setValueAtTime(880, t);
		o.frequency.exponentialRampToValueAtTime(1320, t + 0.08);
		g.gain.setValueAtTime(0.0001, t0);
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
		o.connect(g).connect(audioCtx.destination);
		o.start(t0);
		o.stop(t + 0.4);
	} catch {}
}

export async function requestNotificationPermission() {
	if (!("Notification" in window)) return "unsupported";
	if (Notification.permission === "default") return Notification.requestPermission();
	return Notification.permission;
}

// Why this message got your attention (shown on the pop-up card)
export function popupReason(buf, msg) {
	if (msg.highlight) return "Mentioned you";
	if (buf.type === "query") return msg.type === "notice" ? "Notice" : "Direct message";
	return "Watching this conversation";
}

export const POPUP_MS = 3000;
let popupSeq = 0;
function showPopup(buf, msg, title, body, avatar) {
	addPopup({ bufId: buf.id, title, reason: popupReason(buf, msg), text: body, avatar }, POPUP_MS);
}
function addPopup(card, ms) {
	const id = ++popupSeq;
	const list = state.ui.popups;
	list.push({ id, ...card });
	while (list.length > 4) list.shift(); // a flood never covers the screen
	setTimeout(() => {
		const i = list.findIndex((p) => p.id === id);
		if (i !== -1) list.splice(i, 1);
	}, ms);
}

/** Someone on your friends list came online. Shorter than a message: there's nothing to read twice. Clicking it opens a DM. */
export function showFriendPopup(netId, friend, text, avatar) {
	if (isQuiet(state.settings.quietHours, new Date(), null)) return;
	addPopup({ dm: { netId, nick: friend.nick }, title: friend.name, reason: /* i18n */ "Your friend is online", text, avatar }, 2000);
}

export function showTestPopup() {
	showPopup({ id: "", type: "channel" }, { highlight: true }, "Orivel", "This is how a notification looks", null);
}

export function notifyMessage(buf, msg) {
	if (!state || buf.muted || buf.request) return;
	const isDM = buf.type === "query" && msg.type !== "notice";
	if (!msg.highlight && !(isDM && state.prefs.notifyDMs) && !(buf.notifyAll && msg.type !== "notice")) return;
	if (isQuiet(state.settings.quietHours, new Date(), null)) return; // by this device's clock
	if (state.prefs.notifySound) playPing();
	const title = isDM ? `${msg.nick}` : buf.type === "server" ? state.networks[buf.netId]?.name || msg.nick || "Server" : `${msg.nick} in ${buf.name}`;
	const body = stripFormatting(msg.text).slice(0, 200);
	const user = state.users[buf.netId]?.[String(msg.nick).toLowerCase()];
	if (state.prefs.notifyPopup) showPopup(buf, msg, title, body, user?.avatar);
	if (!state.prefs.notifyDesktop || !("Notification" in window) || Notification.permission !== "granted") return;
	try {
		const n = new Notification(title, {
			body,
			tag: buf.id,
			icon: user?.avatar || "/icon.svg",
			data: { bufId: buf.id },
			silent: true,
		});
		n.onclick = () => {
			window.focus();
			import("../store.js").then((m) => m.setActive(buf.id)); // in its pane or window too
			n.close();
		};
	} catch {
		// Some mobile browsers only allow notifications from a service worker
		navigator.serviceWorker?.ready.then((reg) => reg.showNotification(title, { body, tag: buf.id, data: { bufId: buf.id } })).catch(() => {});
	}
}
