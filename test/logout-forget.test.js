// Signing out removes this account's traces from the browser (not only at the next account's sign-in).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ACCOUNT_KEYS, forgetAccount, dropPushSubscription } from "../client/src/lib/forget.js";

const src = path.join(import.meta.dirname, "../client/src");
const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.(js|vue)$/.test(e.name) ? [path.join(d, e.name)] : []));

test("logout removes the account's keys and keeps the device's", () => {
	const store = new Map([...ACCOUNT_KEYS.map((k) => [k, "x"]), ["orivel.devicePrefs", "{}"]]);
	forgetAccount({ removeItem: (k) => store.delete(k) });
	assert.deepEqual([...store.keys()], ["orivel.devicePrefs"]);
	for (const k of ["orivel.active", "orivel.prefs", "orivel.themeCSS", "orivel.guestNick", "orivel.layout"]) assert.ok(ACCOUNT_KEYS.includes(k), k);
	const store2 = fs.readFileSync(path.join(src, "store.js"), "utf8");
	const logout = store2.slice(store2.indexOf("export async function logout"));
	assert.match(logout.slice(0, logout.indexOf("location.reload()")), /forgetAccount\(\)[\s\S]*dropPushSubscription\(\)/);
});

test("every orivel.* key the web app stores is either cleared at logout or a known device setting", () => {
	const DEVICE = ["orivel.devicePrefs", "orivel.collapsed", "orivel.releaseDismissed", "orivel.reloadedFor"];
	const keys = new Set(files(src).flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/["'](orivel\.[a-zA-Z]+)["']/g)].map((m) => m[1])));
	for (const k of keys) assert.ok(ACCOUNT_KEYS.includes(k) || DEVICE.includes(k), `decide whether logout clears ${k}`);
});

test("the browser's push subscription is dropped, and a stuck service worker can't hold up signing out", async () => {
	let unsubscribed = false;
	await dropPushSubscription({ getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ unsubscribe: async () => (unsubscribed = true) }) } }) });
	assert.ok(unsubscribed);
	const t = Date.now();
	await dropPushSubscription({ getRegistration: () => new Promise(() => {}) }, 50);
	assert.ok(Date.now() - t < 1000);
	await dropPushSubscription(undefined);
	await dropPushSubscription({ getRegistration: async () => { throw new Error("no"); } });
});
