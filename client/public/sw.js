// Service worker: lets Orivel be installed as an app and receive Web Push notifications
// (sent by the server only when no Orivel tab is visible). Network-first; no offline cache.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
	let d = {};
	try {
		d = e.data ? e.data.json() : {};
	} catch {
		d = { title: "Orivel", body: e.data ? e.data.text() : "" };
	}
	// The unread count on the app's icon (Badging API: installed apps on iOS/iPadOS 16.4+, macOS,
	// Windows and ChromeOS; Android shows a dot or count from the notifications instead).
	if (Number.isInteger(d.badge) && self.navigator.setAppBadge) self.navigator.setAppBadge(d.badge).catch(() => {});
	// Read on another device: take this conversation's notification down (Android's launcher dot goes
	// with the last one). Nothing new is shown.
	// A kind of message this version doesn't know (from a newer server): show nothing rather than a
	// blank notification.
	if (d.type && d.type !== "read") return;
	if (d.type === "read") {
		if (d.badge === 0 && self.navigator.clearAppBadge) self.navigator.clearAppBadge().catch(() => {});
		e.waitUntil(self.registration.getNotifications(d.tag ? { tag: d.tag } : {}).then((list) => list.forEach((n) => n.close())));
		return;
	}
	e.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
			// A visible tab already shows its own notification.
			if (d.tag !== "orivel-test" && !d.call && list.some((c) => c.visibilityState === "visible")) return;
			// The Settings Test button waits for this to say where a push got lost.
			const told = (shown, error) => d.tag === "orivel-test" && list.forEach((c) => c.postMessage({ type: "push-test-result", shown, error, permission: self.Notification ? self.Notification.permission : "unknown" }));
			return self.registration.showNotification(d.title || "Orivel", {
				body: d.body || "",
				tag: d.tag || undefined,
				// Silent: sent while you're using Orivel on another device. It's there (and gives Android's
				// launcher its dot) without a sound or buzz.
				renotify: !!d.tag && !d.silent,
				// An incoming call stays up until it's dealt with, and buzzes like a call.
				requireInteraction: !!d.call,
				vibrate: d.call ? [400, 200, 400, 200, 400] : undefined,
				silent: !!d.silent,
				icon: "/icon-192.png",
				// Android draws the small status-bar badge from the alpha channel only, so it must be a silhouette.
				badge: "/icon-monochrome-512.png",
				timestamp: d.time || Date.now(),
				data: { bufId: d.bufId || null },
			}).then(() => told(true), (e) => told(false, String((e && e.message) || e)));
		}),
	);
});

// The browser replaced or ended the subscription (key rotation, expiry). Subscribe again with the same
// server key; the app sends the new one to the server the next time it connects.
self.addEventListener("pushsubscriptionchange", (e) => {
	const key = e.oldSubscription && e.oldSubscription.options && e.oldSubscription.options.applicationServerKey;
	if (!key || e.newSubscription) return;
	e.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => {}));
});

self.addEventListener("notificationclick", (e) => {
	e.notification.close();
	const target = e.notification.data && e.notification.data.bufId;
	e.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
			for (const c of list) {
				c.postMessage({ type: "open-buffer", bufId: target });
				return c.focus();
			}
			return self.clients.openWindow(target ? "/#" + encodeURIComponent(target) : "/");
		}),
	);
});
