// Optional add-ons for one installation, in server/private/*.js. That folder isn't part of the published code:
// without it the list below is empty and nothing changes.
//
// An add-on may export:
//   onChannelMessage({ net, buffer, nick, user, host, type, text }) -> called for each live (not history)
//     message or notice in a channel, after it has been stored. `net` is the Network.
//   onPrivateNotice({ net, buffer, nick, user, host, text, time }) -> true to take a live notice sent to you
//     (not to a channel) instead of showing it; `buffer` is the window it would have gone to. An add-on that takes
//     it may show something else there, e.g. net.addMessage(buffer, { type: "card", text, extra: { title, kicker, rows } }).
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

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

export const addons = await load(fileURLToPath(new URL("./private/", import.meta.url)));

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
