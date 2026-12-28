// Optional add-ons for one installation, in client/src/private/*.js. That folder isn't part of the published
// code: without it only Orivel's own (friends.js, built the same way) are in the list below.
//
// An add-on may export:
//   nicksInText({ text, sender, bufferName }) -> the nicks in a message line that should get a nick menu
//     (text is the line without IRC formatting; sender is who sent the line)
//   channelMenuExtra -> { label, items: [{ id, label, template }] }: what right-clicking a #channel in such a line offers
//     (template is a command with {channel}, e.g. "/topic {channel}"); applies to the lines nicksInText accepts
//   channelPromptExtra -> { label, items: [{ id, label, template }] }: buttons in the prompt that left-clicking any
//     #channel you're not in opens (between Cancel and Join, which stays the default)
//   menuExtra -> { label, items: [{ id, label, icon, template }] }: a section shown at the top of that menu
//     (templates are commands, as in Settings -> Right-click menus, e.g. "/whois {nick}")
//   sidebarSection -> a component shown under each network in the sidebar, after the notify list. Props: net, collapsed
//     (is its section folded?), toggle (fold/unfold it)
//   windows -> { name: component }: opened with openModal("addon:name", { netId, … })
//   whoisSection -> a component shown at the end of a /whois card's rows (render <dt>/<dd> pairs). Props: netId, nick,
//     time (when that WHOIS came)
//   userMenu({ net, netId, nick, user }) -> { label, items: [{ id, label, icon, run }] } or null: a section of its own in the nick menu
// net.addons[name] is what its server part (server/addons.js) sent with net.setAddonData.

let found = [];
try {
	found = Object.values(import.meta.glob(["./friends.js", "../private/*.js"], { eager: true }));
} catch {} // not built by Vite (e.g. the tests): no add-ons

export const addons = found;

/** The nicks add-ons mark in this line: [{ nick, extra }], each nick once, in the order given. */
export function addonNicks(ctx, list = addons) {
	const out = [];
	const seen = new Set();
	for (const a of list) {
		if (typeof a.nicksInText !== "function") continue;
		let nicks = [];
		try {
			nicks = a.nicksInText(ctx) || [];
		} catch {
			continue; // a broken add-on mustn't break the chat
		}
		for (const nick of nicks) {
			const n = String(nick || "");
			if (!n || n.length > 64 || seen.has(n.toLowerCase())) continue;
			seen.add(n.toLowerCase());
			out.push({ nick: n, extra: a.menuExtra || null });
		}
	}
	return out;
}

/** Components add-ons show under each network in the sidebar. */
export const addonSidebar = (list = addons) => list.map((a) => a.sidebarSection).filter(Boolean);

/** Components add-ons add to /whois cards. */
export const addonWhois = (list = addons) => list.map((a) => a.whoisSection).filter(Boolean);

/** The add-on window that this modal name ("addon:…") stands for, or null. */
export function addonWindow(modal, list = addons) {
	const name = /^addon:(.+)$/.exec(modal || "")?.[1];
	return (name && list.find((a) => a.windows && Object.hasOwn(a.windows, name))?.windows[name]) || null;
}

/** The sections add-ons put in the nick menu. */
export function addonUserSections(ctx, list = addons) {
	const out = [];
	for (const a of list) {
		if (typeof a.userMenu !== "function") continue;
		try {
			const s = a.userMenu(ctx);
			if (s?.items?.length) out.push({ id: "addon-" + s.label.toLowerCase(), label: s.label, items: s.items });
		} catch {} // a broken add-on mustn't break the menu
	}
	return out;
}

/** The add-ons' buttons for the left-click join prompt: { items } or null. */
export function addonPromptExtra(list = addons) {
	const items = list.flatMap((a) => (Array.isArray(a.channelPromptExtra?.items) ? a.channelPromptExtra.items : []));
	return items.length ? { items } : null;
}

/** What right-clicking a #channel in this line offers: { label, items } from the add-ons that recognise the line, or null. */
export function addonChannelExtra(ctx, list = addons) {
	for (const a of list) {
		if (!a.channelMenuExtra?.items?.length || typeof a.nicksInText !== "function") continue;
		try {
			if ((a.nicksInText(ctx) || []).length) return a.channelMenuExtra;
		} catch {} // a broken add-on mustn't break the chat
	}
	return null;
}

/**
 * Split text segments so each add-on nick becomes its own "addon-nick" segment (first appearance of each, as a
 * whole word: not inside a longer nick).
 */
export function withAddonNicks(segs, marks) {
	if (!marks.length) return segs;
	let out = segs;
	for (const { nick, extra } of marks) {
		const next = [];
		let done = false;
		for (const s of out) {
			if (done || s.type !== "text") {
				next.push(s);
				continue;
			}
			const i = findWord(s.text, nick);
			if (i < 0) {
				next.push(s);
				continue;
			}
			if (i > 0) next.push({ ...s, text: s.text.slice(0, i) });
			next.push({ ...s, type: "addon-nick", text: s.text.slice(i, i + nick.length), extra });
			if (i + nick.length < s.text.length) next.push({ ...s, text: s.text.slice(i + nick.length) });
			done = true;
		}
		out = next;
	}
	return out;
}

// A nick may contain { and }, so "{a}" is ambiguous. Only a line an add-on recognises can say otherwise: a log relay may open its command
// lines with "{nick} COMMAND", so a nick wrapped in {…} at the very start counts as a whole word.
const NICKCHAR = /[\w\-[\]\\`^{}|]/;
function findWord(text, word) {
	let from = 0;
	for (;;) {
		const i = text.indexOf(word, from);
		if (i < 0) return -1;
		const before = i > 0 ? text[i - 1] : "";
		const after = text[i + word.length] || "";
		if (!(before && NICKCHAR.test(before)) && !(after && NICKCHAR.test(after))) return i;
		if (i === 1 && before === "{" && after === "}") return i; // "{nick} " opening a line
		from = i + 1;
	}
}
