import { stripFormatting } from "./format.js";
import { isQuiet } from "../../../server/quiet.js";

let state;
export function bindNotifyState(s) {
	state = s;
}

let audioCtx;
export function playPing() {
	try {
		audioCtx = audioCtx || new AudioContext();
		const t = audioCtx.currentTime;
		const o = audioCtx.createOscillator();
		const g = audioCtx.createGain();
		o.type = "sine";
		o.frequency.setValueAtTime(880, t);
		o.frequency.exponentialRampToValueAtTime(1320, t + 0.08);
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
		o.connect(g).connect(audioCtx.destination);
		o.start(t);
		o.stop(t + 0.4);
	} catch {}
}

export async function requestNotificationPermission() {
	if (!("Notification" in window)) return "unsupported";
	if (Notification.permission === "default") return Notification.requestPermission();
	return Notification.permission;
}

export function notifyMessage(buf, msg) {
	if (!state || buf.muted || buf.request) return;
	const isDM = buf.type === "query" && msg.type !== "notice";
	if (!msg.highlight && !(isDM && state.prefs.notifyDMs) && !(buf.notifyAll && msg.type !== "notice")) return;
	if (isQuiet(state.settings.quietHours, new Date(), null)) return; // by this device's clock
	if (state.prefs.notifySound) playPing();
	if (!state.prefs.notifyDesktop || !("Notification" in window) || Notification.permission !== "granted") return;
	const title = isDM ? `${msg.nick}` : buf.type === "server" ? state.networks[buf.netId]?.name || msg.nick || "Server" : `${msg.nick} in ${buf.name}`;
	const body = stripFormatting(msg.text).slice(0, 200);
	const user = state.users[buf.netId]?.[String(msg.nick).toLowerCase()];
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
