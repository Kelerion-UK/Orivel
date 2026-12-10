// What right-clicking a conversation offers: its messages, its header, or its entry in the sidebar.
// To add an option, add an entry here.
//   when(buf)  show it for this conversation (omit: always)
//   confirm    label for a second click, for anything that can't be undone
import { send, openModal } from "../store.js";

const notifyAll = (buf, value) => send({ t: "buffer-flag", netId: buf.netId, bufId: buf.id, flag: "notifyAll", value });

export const CHAT_ACTIONS = [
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
		id: "clear-history",
		label: /* i18n */ "Clear history",
		confirm: /* i18n */ "Click again to delete it",
		title: /* i18n */ "Deletes the history stored here for this conversation, on all your devices. Other people keep their own copies.",
		icon: "trash",
		danger: true,
		run: (buf) => send({ t: "buffer-clear", netId: buf.netId, bufId: buf.id }),
	},
];

export const chatActions = (buf) => CHAT_ACTIONS.filter((a) => !a.when || a.when(buf));
