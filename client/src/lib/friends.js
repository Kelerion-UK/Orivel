// The friends list kept by a network's services (server/friends.js): a sidebar section, a window to manage it, and
// entries in the nick menu. net.addons.friends is only there when the network offers it and you're logged in.
import { defineAsyncComponent } from "vue";
import { getUser, onAddonData, request, state, toast } from "../store.js";
import { cameOnline } from "./friendsonline.js";
import { t } from "./i18n.js";
import { showFriendPopup } from "./notify.js";
import FriendsSection from "../components/FriendsSection.vue";

export const sidebarSection = FriendsSection;
export const windows = { friends: defineAsyncComponent(() => import("../components/FriendsWindow.vue")) };

onAddonData("friends", (net, data, before) => {
	if (!state.prefs.friendPopup) return;
	for (const f of cameOnline(before, data)) {
		const as = same(f.nick, f.name) ? "" : t("online as {nick}", { nick: f.nick });
		showFriendPopup(net.id, f, as || (state.networkOrder.length > 1 ? net.name : ""), getUser(net.id, f.nick)?.avatar);
	}
});

/** Ask the friends service for a change: { ok, text } with its own words, or { ok: false, error }. */
export async function change(netId, cmd, arg) {
	return (await request({ t: "addon", name: "friends", netId, cmd, arg })) || { ok: false, error: t("No answer from the friends service") };
}

const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

export function userMenu({ net, netId, nick, user }) {
	const f = net?.addons?.friends;
	if (!f || same(nick, net.nick)) return null;
	const is = (n) => same(n, user?.account) || same(n, nick);
	const act = (id, label, icon, cmd, arg) => ({
		id: "friends-" + id,
		label,
		icon,
		run: () => change(netId, cmd, arg).then((r) => toast(r.text || r.error || t("Done"), r.ok ? "info" : "error")),
	});
	const friend = f.friends.find((x) => is(x.name) || same(x.nick, nick));
	if (friend) return { label: "Friends", items: [act("remove", /* i18n */ "Remove from friends", "x", "REMOVE", friend.name)] };
	const asked = f.in.find((x) => is(x.name));
	if (asked) return { label: "Friends", items: [act("accept", /* i18n */ "Accept friend request", "check", "ACCEPT", asked.name), act("decline", /* i18n */ "Decline friend request", "x", "DECLINE", asked.name)] };
	const sent = f.out.find((x) => is(x.name));
	if (sent) return { label: "Friends", items: [act("cancel", /* i18n */ "Take back friend request", "x", "CANCEL", sent.name)] };
	const blocked = f.blocked.find(is);
	if (blocked) return { label: "Friends", items: [act("unblock", /* i18n */ "Unblock friend requests", "check", "UNBLOCK", blocked)] };
	return { label: "Friends", items: [act("add", /* i18n */ "Ask to be friends", "plus", "ADD", nick)] };
}
