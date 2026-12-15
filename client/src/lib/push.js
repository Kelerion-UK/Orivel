import { t } from "./i18n.js";
// Web Push subscription for "notify me when Orivel isn't open".
import { state, request } from "../store.js";
import { diagnosePush } from "./push-test.js";

export function pushSupport() {
	if (state.guest) return { ok: false, why: "Not available in guest chat — ask for an account to get notifications on your phone." };
	if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
		// iOS/iPadOS only allows push for web apps added to the Home Screen.
		if (/iPad|iPhone|iPod/.test(navigator.userAgent)) return { ok: false, why: "On iPhone/iPad: Share → Add to Home Screen, then open Orivel from there and turn this on." };
		return { ok: false, why: "This browser doesn't support push notifications." };
	}
	if (!window.isSecureContext) return { ok: false, why: "Needs Orivel to be opened over HTTPS." };
	if (!state.server?.vapidPublicKey) return { ok: false, why: "Push is turned off on this Orivel server." };
	return { ok: true };
}

export async function currentSubscription() {
	try {
		const reg = await navigator.serviceWorker.ready;
		return await reg.pushManager.getSubscription();
	} catch {
		return null;
	}
}

function deviceName() {
	const ua = navigator.userAgent;
	const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
	const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
	return `${br} on ${os}`;
}

// One subscribe at a time: the Settings switch and the reconnect check could otherwise race, each
// seeing the other's brand-new subscription as unknown and ending it (seen as an instant HTTP 410).
let enabling = null;
export function enablePush() {
	return (enabling ||= doEnablePush().finally(() => (enabling = null)));
}

async function doEnablePush() {
	const perm = await Notification.requestPermission();
	if (perm !== "granted") throw new Error(t("Notifications are blocked for this site in the browser's settings."));
	const reg = await navigator.serviceWorker.ready;
	let sub = await reg.pushManager.getSubscription();
	const key = state.server.vapidPublicKey;
	// The server forgets a subscription when the push service says it's dead (404/410), or when it's
	// removed from another device. Re-sending that endpoint would leave this device getting nothing.
	if (sub && !(state.pushDevices || []).some((d) => d.endpoint === sub.endpoint)) {
		await sub.unsubscribe().catch(() => {});
		sub = null;
	}
	// A subscription made for another server key can't be used; replace it.
	if (sub && sub.options?.applicationServerKey) {
		const cur = btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		if (cur !== key) {
			await sub.unsubscribe();
			sub = null;
		}
	}
	if (!sub) {
		const raw = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
		sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
	}
	const r = await request({ t: "push-subscribe", sub: sub.toJSON(), device: deviceName(), sound: state.prefs.notifySound !== false });
	if (!r.ok) throw new Error(r.error || t("The server refused the subscription"));
	state.pushDevices = [...(state.pushDevices || []).filter((d) => d.endpoint !== sub.endpoint), { endpoint: sub.endpoint, device: deviceName(), added: Date.now() }];
	setWanted(true);
	return sub;
}

/** This device's Sound switch also decides whether its push notifications make a sound. */
export async function setPushSound(on) {
	const sub = await currentSubscription();
	if (sub) await request({ t: "push-sound", endpoint: sub.endpoint, on: !!on });
}

export async function disablePush() {
	setWanted(false);
	const sub = await currentSubscription();
	if (sub) {
		await request({ t: "push-unsubscribe", endpoint: sub.endpoint });
		state.pushDevices = (state.pushDevices || []).filter((d) => d.endpoint !== sub.endpoint);
		await sub.unsubscribe().catch(() => {});
	}
}

export function testPush(opts = {}) {
	return diagnosePush({ state, req: request, currentSubscription, ...opts });
}

export async function forgetDevice(endpoint) {
	await request({ t: "push-unsubscribe", endpoint, remote: true });
	state.pushDevices = (state.pushDevices || []).filter((d) => d.endpoint !== endpoint);
}

// This device has push turned on. Kept apart from the subscription itself, which the browser or the
// push service can end on its own (Chrome does after a push that shows nothing, or when it rotates keys).
const WANT = "orivel.pushWanted";
function setWanted(on) {
	try {
		on ? localStorage.setItem(WANT, "1") : localStorage.removeItem(WANT);
	} catch {}
}

/**
 * On connecting: if push is on for this device but the browser or the server has lost the subscription,
 * subscribe again without asking. Not if it was removed from another device's list (that was a choice),
 * nor if notification permission has been taken away.
 */
export async function resyncPush() {
	let wanted = false;
	try {
		wanted = localStorage.getItem(WANT) === "1";
	} catch {}
	const perm = globalThis.Notification?.permission || "unsupported";
	const sup = pushSupport();
	const sub = sup.ok ? await currentSubscription() : null;
	const known = !!sub && (state.pushDevices || []).some((d) => d.endpoint === sub.endpoint);
	let action = "none";
	if (!sup.ok || perm !== "granted") action = "unavailable";
	else if (known) setWanted(true); // also marks devices subscribed before this setting existed
	else if (!wanted) action = "not wanted";
	else if (sub && (state.pushRemoved || []).includes(sub.endpoint)) (setWanted(false), (action = "removed elsewhere"));
	else {
		try {
			const s = await enablePush();
			state.pushEndpoint = s.endpoint;
			action = "resubscribed";
		} catch (e) {
			action = "failed: " + String(e?.message || e).slice(0, 80);
		}
	}
	// One line in the server log per connect when something is off, to find out why a phone loses push.
	if (wanted || sub) request({ t: "push-diag", perm, wanted, local: sub ? sub.endpoint.slice(-8) : null, known, action, device: deviceName() }).catch(() => {});
}
