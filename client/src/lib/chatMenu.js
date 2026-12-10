// What right-clicking a conversation offers: its messages, its header, or its entry in the sidebar.
// To add an option, add an entry here.
//   when(buf)  show it for this conversation (omit: always)
//   confirm    label for a second click, for anything that can't be undone
//   inSidebar  false: the sidebar's own menu already offers it
import { send, openModal, state } from "../store.js";
import { fold } from "./format.js";

const flag = (buf, name, value) => send({ t: "buffer-flag", netId: buf.netId, bufId: buf.id, flag: name, value });
const notifyAll = (buf, value) => flag(buf, "notifyAll", value);
const ignored = (buf) => (state.networks[buf.netId]?.config?.ignores || []).some((x) => fold(x) === fold(buf.name));
const command = (buf, text) => send({ t: "send", netId: buf.netId, bufId: buf.id, text });
const toggle = (id, on, label, icon, name, value) => ({ id, label, icon, inSidebar: false, when: on, run: (buf) => flag(buf, name, value) });

export const CHAT_ACTIONS = [
	toggle("pin", (b) => b.type !== "server" && !b.pinned, /* i18n */ "Pin", "pin", "pinned", true),
	toggle("unpin", (b) => b.type !== "server" && b.pinned, /* i18n */ "Unpin", "pin", "pinned", false),
	toggle("mute", (b) => !b.muted, /* i18n */ "Mute", "bell-off", "muted", true),
	toggle("unmute", (b) => b.muted, /* i18n */ "Unmute", "bell", "muted", false),
	{
		id: "notify-all",
		label: /* i18n */ "Notify for every message",
		icon: "bell",
		when: (buf) => buf.type === "channel" && !buf.muted && !buf.notifyAll,
		run: (buf) => notifyAll(buf, true),
	},
	{
		id: "notify-mentions",
		label: /* i18n */ "Notify for mentions only",
		icon: "at",
		when: (buf) => buf.type === "channel" && !buf.muted && buf.notifyAll,
		run: (buf) => notifyAll(buf, false),
	},
	{
		id: "channel",
		label: /* i18n */ "Channel settings…",
		icon: "settings",
		when: (buf) => buf.type === "channel" && buf.joined,
		run: (buf) => openModal("channel", { bufId: buf.id }),
	},
	{
		id: "links",
		label: /* i18n */ "Links and files",
		icon: "list",
		when: (buf) => buf.type !== "server",
		run: (buf) => openModal("search", { bufId: buf.id, mode: "links" }),
	},
	{
		id: "date",
		label: /* i18n */ "Jump to date…",
		icon: "search",
		when: (buf) => buf.type !== "server",
		run: (buf) => openModal("search", { bufId: buf.id, mode: "date" }),
	},
	{
		id: "ignore",
		label: /* i18n */ "Ignore this person",
		icon: "eye-off",
		inSidebar: false,
		when: (buf) => buf.type === "query" && !ignored(buf),
		run: (buf) => command(buf, "/ignore " + buf.name),
	},
	{
		id: "unignore",
		label: /* i18n */ "Stop ignoring",
		icon: "eye",
		inSidebar: false,
		when: (buf) => buf.type === "query" && ignored(buf),
		run: (buf) => command(buf, "/unignore " + buf.name),
	},
	{
		id: "clear-history",
		label: /* i18n */ "Clear history",
		confirm: /* i18n */ "Click again to delete it",
		title: /* i18n */ "Deletes the history stored here for this conversation, on all your devices. Other people keep their own copies.",
		icon: "trash",
		danger: true,
		run: (buf) => send({ t: "buffer-clear", netId: buf.netId, bufId: buf.id }),
	},
];

export const chatActions = (buf, { sidebar = false } = {}) => CHAT_ACTIONS.filter((a) => (!a.when || a.when(buf)) && !(sidebar && a.inSidebar === false));
