// Optional add-ons for one installation, in server/private/*.js. That folder isn't part of the published code:
// without it only Orivel's own (friends.js) are in the list below.
//
// An add-on may export:
//   onChannelMessage({ net, buffer, nick, user, host, type, text }) -> called for each live (not history)
//     message or notice in a channel, after it has been stored. `net` is the Network.
//   onPrivateNotice({ net, buffer, nick, user, host, text, time }) -> true to take a live notice sent to you
//     (not to a channel) instead of showing it; `buffer` is the window it would have gone to. An add-on that takes
//     it may show something else there, e.g. net.addMessage(buffer, { type: "card", text, extra: { title, kicker, rows } }).
//   onLogin({ net }) -> connected, and logged in to an account or out of it (net.conn.account), or the code was just updated
//   onDisconnect({ net }) -> the connection is gone
//   onHideLine({ net, nick, user, host, channel, text }) -> true to drop a live or replayed line from someone else
//     before it is shown, stored or logged (like a "Hidden lines" rule the user can't see); `channel` is the window name
//   onLine({ net, msg }) -> true to take a live numeric, or a notice sent to you, before anything else sees it
//   name + onRequest({ net, session, m }) -> answers what this add-on's own page code asks ({ t: "addon", name, … }):
//     an object, or a promise of one. Guests can send these too: check everything in m, and limit how often.
//   serviceAliases -> { command: "Service" }: more commands like /ns, answered in the window they were typed in
// net.setAddonData(name, data) sends an add-on's data to the pages (null takes it away).
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import * as friends from "./friends.js";

async function load(dir) {
	let files = [];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
	} catch {
		return []; // no private folder: no add-ons
	}
	const out = [];
	for (const f of files) {
		try {
			out.push(await import(pathToFileURL(join(dir, f)).href));
		} catch (e) {
			console.error(`add-on ${f} failed to load: ${e.message}`);
		}
	}
	return out;
}

// Friends is part of Orivel, built the same way
export const addons = [friends, ...(await load(fileURLToPath(new URL("./private/", import.meta.url))))];

/** Tell add-ons about a channel message; a broken add-on mustn't break the connection. */
export function channelMessage(ctx, list = addons) {
	for (const a of list) {
		if (typeof a.onChannelMessage !== "function") continue;
		try {
			a.onChannelMessage(ctx);
		} catch (e) {
			console.error(`add-on error: ${e.message}`);
		}
	}
}

/** Call one of the add-ons' plain hooks; true when one answered true. */
export function tellAddons(hook, ctx, list = addons) {
	for (const a of list) {
		if (typeof a[hook] !== "function") continue;
		try {
			if (a[hook](ctx) === true) return true;
		} catch (e) {
			console.error(`add-on error: ${e.message}`);
		}
	}
	return false;
}

/** The service a command like /ns talks to, if an add-on names one. */
export function addonServiceAlias(cmd, list = addons) {
	for (const a of list) if (a.serviceAliases && Object.hasOwn(a.serviceAliases, cmd)) return a.serviceAliases[cmd];
	return null;
}

/** Pass a page's request to the add-on it names. */
export async function addonRequest(ctx, list = addons) {
	const a = list.find((x) => x.name && x.name === ctx.m.name && typeof x.onRequest === "function");
	if (!a) return { ok: false, error: "Not available here" };
	try {
		return (await a.onRequest(ctx)) || { ok: true };
	} catch (e) {
		console.error(`add-on error: ${e.message}`);
		return { ok: false, error: "That didn't work" };
	}
}

/** Offer a notice sent to you to the add-ons: true when one took it (it isn't shown as a line). */
export function privateNotice(ctx, list = addons) {
	for (const a of list) {
		if (typeof a.onPrivateNotice !== "function") continue;
		try {
			if (a.onPrivateNotice(ctx) === true) return true;
		} catch (e) {
			console.error(`add-on error: ${e.message}`);
		}
	}
	return false;
}
