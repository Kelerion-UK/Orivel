// What signing out removes from this browser. On a shared computer the next person shouldn't see
// which conversation was open, this account's layout, settings or theme, or a guest's nickname.
// Device settings (orivel.devicePrefs: scale, sounds…) stay: they belong to the device.
export const ACCOUNT_KEYS = ["orivel.prefs", "orivel.prefsOwner", "orivel.active", "orivel.reactionsDropped", "orivel.menuCollapsed", "orivel.layout", "orivel.themeCSS", "orivel.guestNick", "orivel.pushWanted"];

export function forgetAccount(storage = globalThis.localStorage) {
	for (const k of ACCOUNT_KEYS) {
		try {
			storage?.removeItem(k);
		} catch {}
	}
}

/** The server already stops pushing to a signed-out browser; this drops the browser's own subscription too. */
export async function dropPushSubscription(sw = globalThis.navigator?.serviceWorker, ms = 2000) {
	const drop = (async () => {
		const reg = await sw?.getRegistration();
		const sub = await reg?.pushManager?.getSubscription();
		await sub?.unsubscribe();
	})().catch(() => {});
	await Promise.race([drop, new Promise((r) => setTimeout(r, ms))]); // never hold up signing out
}
