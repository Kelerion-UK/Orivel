// Browser storage from before the rename (keys "lumen.*"): copied once to the new names ("orivel.*"), so
// per-device settings, drafts and the open window survive the update. Imported first, before the store reads them.
for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
	try {
		for (const key of Object.keys(store)) {
			if (!key.startsWith("lumen.")) continue;
			const fresh = "orivel." + key.slice(6);
			if (store.getItem(fresh) === null) store.setItem(fresh, store.getItem(key));
			store.removeItem(key);
		}
	} catch {} // storage unavailable (private mode, blocked): nothing to move
}
