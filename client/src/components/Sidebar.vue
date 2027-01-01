<script setup>
import { t as tr, tn } from "../lib/i18n.js";
import { ref, computed, watch, nextTick } from "vue";
import { state, savePrefs, clampSidebar, applySidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX, sidebarTree, setActive, openModal, send, getUser, activeNetwork, markRead, moveNetwork, setNetworkOrder, moveBuffer, setGroupOrder, groupPosition, openUserMenu, brandName, logout, layoutMode, openBeside } from "../store.js";
import Icon from "./Icon.vue";

// ---- the left panel's width: drag its right edge (per device; double-click or Home resets) ----
const side = ref(null);
function setWidth(w) {
	state.prefs.sidebarWidth = clampSidebar(w);
	applySidebarWidth();
	savePrefs();
}
function startResize(e) {
	if (e.button !== 0) return;
	e.preventDefault();
	const left = side.value.getBoundingClientRect().left;
	const el = e.currentTarget;
	el.setPointerCapture(e.pointerId);
	document.body.classList.add("resizing");
	let w = 0;
	const move = (ev) => {
		w = clampSidebar(ev.clientX - left);
		document.documentElement.style.setProperty("--sidebar-w", w + "px"); // live; saved once, on release
	};
	const up = () => {
		el.removeEventListener("pointermove", move);
		el.removeEventListener("pointerup", up);
		el.removeEventListener("pointercancel", up);
		document.body.classList.remove("resizing");
		if (w) setWidth(w);
	};
	el.addEventListener("pointermove", move);
	el.addEventListener("pointerup", up);
	el.addEventListener("pointercancel", up);
}
function resizeKey(e) {
	const now = Math.round(side.value.getBoundingClientRect().width);
	if (e.key === "ArrowLeft") setWidth(now - 16);
	else if (e.key === "ArrowRight") setWidth(now + 16);
	else if (e.key === "Home") setWidth(0);
	else return;
	e.preventDefault();
}
import Avatar from "./Avatar.vue";
import { addonSidebar } from "../lib/addons.js";
import ChatMenuItems from "./ChatMenuItems.vue";
import { chatActions } from "../lib/chatMenu.js";
import { customNickColor } from "../lib/format.js";

// Guests: clicking your name offers "Log out" (there are no account settings to open)
const meMenu = ref(false);
function meClick() {
	if (state.guest) meMenu.value = !meMenu.value;
	else openModal("settings", { tab: "profile" });
}
const closeMeMenu = () => (meMenu.value = false);
watch(meMenu, (open) => {
	if (open) setTimeout(() => document.addEventListener("click", closeMeMenu, { once: true }));
});

const renaming = ref(null); // netId
const renameValue = ref("");
function startRename(net) {
	renaming.value = net.id;
	renameValue.value = net.name;
	menu.value = null;
	setTimeout(() => document.querySelector(".net-rename")?.select(), 0);
}
function commitRename() {
	const id = renaming.value;
	const name = renameValue.value.trim();
	renaming.value = null;
	if (id && name && name !== state.networks[id]?.name) send({ t: "network-edit", netId: id, config: { name } });
}
const collapsed = ref(JSON.parse(localStorage.getItem("orivel.collapsed") || "{}"));
const menu = ref(null);

function toggle(netId) {
	collapsed.value[netId] = !collapsed.value[netId];
	localStorage.setItem("orivel.collapsed", JSON.stringify(collapsed.value));
}
// Sections (Pinned / Channels / Direct messages) collapse too, remembered per network.
const secKey = (netId, label) => `${netId}::${label}`;
const secCollapsed = (netId, label) => !!collapsed.value[secKey(netId, label)];
function toggleSection(netId, label) {
	toggle(secKey(netId, label));
}
/** What a collapsed section is hiding: missed messages (not muted) and whether any need you. */
function sectionCount(list) {
	let n = 0;
	let hl = false;
	for (const b of list) {
		if (b.muted) continue;
		n += b.unread || 0;
		if (b.highlights || (b.type === "query" && b.unread)) hl = true;
	}
	return n ? { n: n > 999 ? "999+" : n, hl } : null;
}

const addonSections = addonSidebar(); // none in a plain install

/** A network's notify list, online people first, then alphabetical. */
function notifyList(g) {
	return (g.net.config?.notify || [])
		.map((nick) => {
			const u = getUser(g.net.id, nick);
			// Same rule as the avatar's presence dot: MONITOR's answer, else online if we can see them.
			return { nick: u?.nick || nick, online: u ? u.online !== false : undefined };
		})
		.sort((a, b) => (b.online === true) - (a.online === true) || a.nick.localeCompare(b.nick, undefined, { sensitivity: "base" }));
}
function openNotifyDM(g, nick) {
	const existing = Object.values(state.buffers).find((b) => b.netId === g.net.id && b.type === "query" && b.name.toLowerCase() === nick.toLowerCase());
	if (existing) return setActive(existing.id);
	if (g.server) send({ t: "send", netId: g.net.id, bufId: g.server.id, text: "/query " + nick });
}

// Someone typing: dots next to the conversation's name, including the one you have open.
function typers(b) {
	if (!state.prefs.showTyping) return [];
	const now = Date.now();
	return Object.values(state.typing[b.id] || {}).filter((t) => t.state === "active" && t.until > now);
}
const isTyping = (b) => typers(b).length > 0;
const typingTitle = (b) => tr("{names} typing…", { names: typers(b).map((x) => x.nick).join(", ") });

// Keep the menu fully on screen wherever it was opened (e.g. the bottom network in the list):
// shifted up/left as needed, and scrolling if it's taller than the window.
const menuEl = ref(null);
watch(
	() => menu.value && [menu.value.x, menu.value.y, menu.value.buf?.id],
	async (v) => {
		if (!v) return;
		await nextTick();
		const el = menuEl.value;
		if (!el) return;
		const w = el.offsetWidth;
		const h = Math.min(el.offsetHeight, innerHeight - 12);
		menu.value.x = Math.max(6, Math.min(menu.value.x, innerWidth - w - 6));
		menu.value.y = Math.max(6, Math.min(menu.value.y, innerHeight - h - 6));
	},
);

function contextMenu(e, buf) {
	e.preventDefault();
	// A direct message: the person's full menu (as on their whois card), with the conversation's
	// own actions as its first section.
	if (buf.type === "query") {
		const pos = groupPosition(buf.id);
		const extra = [
			layoutMode.value === "tiled" && { id: "c-beside", label: "Open beside", icon: "columns", run: () => openBeside(buf.id, "right") },
			layoutMode.value === "tiled" && { id: "c-below", label: "Open below", icon: "rows", run: () => openBeside(buf.id, "bottom") },
			{ id: "c-read", label: "Mark as read", icon: "check", run: () => markRead(buf.id) },
			{ id: "c-pin", label: buf.pinned ? "Unpin" : "Pin", icon: "pin", run: () => flag(buf, "pinned") },
			{ id: "c-mute", label: buf.muted ? "Unmute" : "Mute", icon: buf.muted ? "bell" : "bell-off", run: () => flag(buf, "muted") },
			pos.index > 0 && { id: "c-up", label: "Move up", icon: "chevron-up", run: () => moveBuffer(buf.id, -1) },
			pos.index < pos.size - 1 && { id: "c-down", label: "Move down", icon: "chevron-down", run: () => moveBuffer(buf.id, 1) },
			...chatActions(buf, { sidebar: true }).map((a) => ({ ...a, id: "c-" + a.id, run: () => a.run(buf) })),
			{ id: "c-close", label: "Close conversation", icon: "x", danger: true, run: () => closeBuf(buf) },
		].filter(Boolean);
		return openUserMenu(e, buf.netId, buf.name, buf.id, { label: "Conversation", items: extra });
	}
	menu.value = { buf, x: e.clientX, y: e.clientY };
	setTimeout(() => window.addEventListener("click", closeMenu, { once: true }), 0);
}
// Something that made the notification sound (a DM or a mention) pulses until it's opened — never when muted
function wantsAttention(b) {
	if (!b || b.muted || b.request) return false;
	if (state.active === b.id && state.focused && !document.hidden) return false; // you're looking at it
	return b.highlights > 0 || ((b.type === "query" || b.notifyAll) && b.unread > 0) || (b.type === "server" && b.highlights > 0);
}
function countTitle(b) {
	const n = b.unread;
	const m = b.highlights;
	return tn(n, "{n} unread message", "{n} unread messages") + (m ? tn(m, ", {n} mentioning you", ", {n} mentioning you") : "");
}
// A network's header: its own mentions; when collapsed, everything hidden inside it too
function netCount(g) {
	const list = collapsed.value[g.net.id] ? [g.server, ...g.pinned, ...g.channels, ...g.queries] : [g.server];
	let n = 0;
	let hl = false;
	for (const b of list) {
		if (!b || b.muted) continue;
		if (b.type === "server") n += b.highlights || 0;
		else n += b.unread || 0;
		if (b.highlights || (b.type === "query" && b.unread)) hl = true;
	}
	return n ? { n: n > 999 ? "999+" : n, hl } : null;
}
function netAttention(g) {
	if (wantsAttention(g.server)) return true;
	return !!collapsed.value[g.net.id] && [...g.pinned, ...g.channels, ...g.queries].some(wantsAttention);
}

// Drag a channel / DM to rearrange it within its group (pinned, channels or DMs) of the same network
const dragBuf = ref(null); // { id, netId, group: [ids] }
const bufDrop = ref(null); // { id, after }
function onBufDragStart(e, b, list) {
	dragBuf.value = { id: b.id, netId: b.netId, group: list.map((x) => x.id) };
	e.dataTransfer.effectAllowed = "move";
	e.dataTransfer.setData("text/plain", b.name);
	e.dataTransfer.setData("application/x-orivel-buffer", b.id); // drop on a pane or the window area (Layout: tiled, floating)
	e.stopPropagation();
}
function onBufDragOver(e, b) {
	const d = dragBuf.value;
	if (!d || !d.group.includes(b.id)) return; // only within the same group
	e.preventDefault();
	e.stopPropagation();
	const r = e.currentTarget.getBoundingClientRect();
	bufDrop.value = b.id === d.id ? null : { id: b.id, after: e.clientY > r.top + r.height / 2 };
}
function onBufDrop(e) {
	const d = dragBuf.value;
	const at = bufDrop.value;
	onBufDragEnd();
	if (!d || !at) return;
	e.preventDefault();
	e.stopPropagation();
	const ids = d.group.filter((id) => id !== d.id);
	ids.splice(ids.indexOf(at.id) + (at.after ? 1 : 0), 0, d.id);
	setGroupOrder(d.netId, ids);
}
function onBufDragEnd() {
	dragBuf.value = null;
	bufDrop.value = null;
}

// Drag a network's header to rearrange the list
const dragNet = ref(null);
const dropAt = ref(null); // { id, after }
function onDragStart(e, netId) {
	if (renaming.value) return e.preventDefault();
	dragNet.value = netId;
	e.dataTransfer.effectAllowed = "move";
	e.dataTransfer.setData("text/plain", netId);
}
function onDragOver(e, netId) {
	if (!dragNet.value) return;
	e.preventDefault();
	const r = e.currentTarget.getBoundingClientRect();
	const after = e.clientY > r.top + Math.min(r.height, 60) / 2;
	dropAt.value = netId === dragNet.value ? null : { id: netId, after };
}
function onDrop(e) {
	e.preventDefault();
	const from = dragNet.value;
	const at = dropAt.value;
	onDragEnd();
	if (!from || !at) return;
	const ids = sidebarTree.value.map((g) => g.net.id).filter((id) => id !== from);
	ids.splice(ids.indexOf(at.id) + (at.after ? 1 : 0), 0, from);
	setNetworkOrder(ids);
}
function onDragEnd() {
	dragNet.value = null;
	dropAt.value = null;
}
const netIndex = (netId) => sidebarTree.value.findIndex((g) => g.net.id === netId);

function closeMenu() {
	menu.value = null;
}
function flag(buf, f) {
	send({ t: "buffer-flag", netId: buf.netId, bufId: buf.id, flag: f, value: !buf[f] });
}
function closeBuf(buf) {
	send({ t: "close", netId: buf.netId, bufId: buf.id });
}
function leaveAsk(buf) {
	if (confirm(tr("Leave {channel}?", { channel: buf.name }))) closeBuf(buf);
}
function rejoin(buf) {
	const server = Object.values(state.buffers).find((b) => b.netId === buf.netId && b.type === "server");
	send({ t: "send", netId: buf.netId, bufId: server.id, text: "/join " + buf.name });
}

const me = computed(() => {
	const net = activeNetwork.value || Object.values(state.networks)[0];
	if (!net) return null;
	return { net, user: getUser(net.id, net.nick) || { nick: net.nick, meta: net.config?.metadata || {} } };
});

function chanLabel(b) {
	return b.name[0] === "&" ? "&" : "#";
}
</script>

<template>
	<aside class="sidebar" :class="{ open: state.ui.sidebarOpen }" ref="side">
		<div class="sidebar-head">
			<div class="sidebar-brand"><img src="/icon.svg" alt="" /> {{ brandName() }}</div>
			<div style="margin-left: auto" class="row">
				<button class="icon-btn" :title="$t('Search messages (Ctrl+Shift+F)')" @click="openModal('search')"><Icon name="search" /></button>
				<button class="icon-btn" :title="$t('Mentions')" @click="openModal('search', { mentions: true })"><Icon name="at" /></button>
				<button v-if="!state.guest" class="icon-btn" :title="$t('Add network')" @click="openModal('network')"><Icon name="plus" /></button>
			</div>
		</div>
		<div class="sidebar-scroll">
			<div
				v-for="g in sidebarTree"
				:key="g.net.id"
				class="net-group"
				:class="{ dragging: dragNet === g.net.id, 'drop-before': dropAt?.id === g.net.id && !dropAt.after, 'drop-after': dropAt?.id === g.net.id && dropAt.after }"
				@dragover="onDragOver($event, g.net.id)"
				@drop="onDrop"
			>
				<div class="net-head" :draggable="sidebarTree.length > 1 && renaming !== g.net.id" :title="sidebarTree.length > 1 ? $t('Drag to rearrange') : null" @dragstart="onDragStart($event, g.net.id)" @dragend="onDragEnd" :class="{ active: state.active === g.server?.id, attention: netAttention(g) }" @click="g.server && setActive(g.server.id)" @contextmenu="g.server && contextMenu($event, g.server)">
					<span class="status-dot" :class="g.net.status" :title="g.net.status"></span>
					<input
						v-if="renaming === g.net.id"
						v-model="renameValue"
						class="input net-rename grow"
						style="padding: 0.15em 0.4em; font-size: 1em; text-transform: none; letter-spacing: 0"
						maxlength="64"
						@click.stop
						@keydown.enter.prevent="commitRename"
						@keydown.esc.stop.prevent="renaming = null"
						@blur="commitRename"
					/>
					<span v-else class="grow" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap" :title="$t('Double-click to rename')" @dblclick.stop="startRename(g.net)">{{ g.net.name }}</span>
					<span v-if="netCount(g)" class="count" :class="{ hl: netCount(g).hl }">{{ netCount(g).n }}</span>
					<span class="net-actions">
						<!-- Always there as "# Channels"; on hover it shrinks to its icon and the other buttons appear -->
						<button class="chan-pill" :title="$t('Browse and join channels')" @click.stop="openModal('chanlist', { netId: g.net.id })"><Icon name="hash" :size="13" /><span class="chan-pill-label">{{ $t("Channels") }}</span></button>
						<button v-if="!state.guest" class="icon-btn net-extra" :title="$t('Network settings')" @click.stop="openModal('network', { netId: g.net.id })"><Icon name="settings" /></button>
						<button class="icon-btn net-extra" :title="collapsed[g.net.id] ? $t('Expand') : $t('Collapse')" @click.stop="toggle(g.net.id)"><Icon name="chevron-down" :style="collapsed[g.net.id] ? 'transform: rotate(-90deg)' : ''" /></button>
					</span>
				</div>
				<template v-if="!collapsed[g.net.id]">
					<template v-for="section in [
						{ label: 'Channels', list: g.channels },
						{ label: 'Pinned', list: g.pinned },
						{ label: 'Direct messages', list: g.queries },
						{ label: 'Message requests', list: g.requests },
					]" :key="section.label">
						<div
							v-if="section.list.length"
							class="section-label row sec-head"
							:class="{ attention: secCollapsed(g.net.id, section.label) && section.list.some(wantsAttention) }"
							:title="secCollapsed(g.net.id, section.label) ? $t('Show ') + section.label.toLowerCase() : $t('Hide ') + section.label.toLowerCase()"
							@click="toggleSection(g.net.id, section.label)"
						>
							<Icon name="chevron-down" :size="12" class="sec-chev" :class="{ shut: secCollapsed(g.net.id, section.label) }" />
							<span class="grow">{{ $t(section.label) }}<template v-if="section.label === 'Direct messages'"> · {{ section.list.length }}</template></span>
							<span v-if="secCollapsed(g.net.id, section.label) && sectionCount(section.list)" class="count" :class="{ hl: sectionCount(section.list).hl }">{{ sectionCount(section.list).n }}</span>
							<button v-if="!state.guest && section.label === 'Direct messages' && !secCollapsed(g.net.id, section.label)" class="btn ghost sm dm-close" style="padding: 0 0.4em; line-height: 1" :title="$t('Past direct messages, with dates')" :aria-label="$t('Past direct messages, with dates')" @click.stop="openModal('pastdms', { netId: g.net.id })"><Icon name="clock" :size="14" /></button>
							<button v-if="!state.guest && section.label === 'Direct messages' && !secCollapsed(g.net.id, section.label)" class="btn ghost sm dm-close" style="padding: 0 0.4em; font-size: 0.95em; text-transform: none; letter-spacing: 0" :title="$t('Close many direct messages at once')" @click.stop="openModal('closedms', { netId: g.net.id })">{{ $t("Close…") }}</button>
						</div>
						<div
							v-for="b in secCollapsed(g.net.id, section.label) ? section.list.filter((x) => x.id === state.active) : section.list"
							:key="b.id"
							class="buf-item"
							:class="{ 'peer-offline': b.type === 'query' && getUser(b.netId, b.name)?.online === false, attention: wantsAttention(b), active: state.active === b.id, unread: b.unread && !b.muted && state.active !== b.id, parted: b.type === 'channel' && !b.joined, 'muted-buf': b.muted, dragging: dragBuf?.id === b.id, 'drop-before': bufDrop?.id === b.id && !bufDrop.after, 'drop-after': bufDrop?.id === b.id && bufDrop.after }"
							:draggable="section.list.length > 1 || layoutMode !== 'single'"
							@dragstart="onBufDragStart($event, b, section.list)"
							@dragover="onBufDragOver($event, b)"
							@drop="onBufDrop"
							@dragend="onBufDragEnd"
							@click="setActive(b.id)"
							@contextmenu="contextMenu($event, b)"
						>
							<Avatar v-if="b.type === 'query'" :nick="b.name" :user="getUser(b.netId, b.name)" :size="24" presence />
							<span v-else class="chan-icon"><img v-if="b.avatar && state.prefs.showAvatars" :src="b.avatar" alt="" @error="($event.target.style.display = 'none')" /><template v-else>{{ chanLabel(b) }}</template></span>
							<span class="name" :style="b.type === 'query' && customNickColor(b.name) ? { color: customNickColor(b.name) } : null">{{ b.name }}</span>
							<span v-if="isTyping(b)" class="typing-dots sb-typing" :title="typingTitle(b)"><i></i><i></i><i></i></span>
							<span v-if="b.unread && b.muted && state.active !== b.id" class="count muted-count" :title="countTitle(b) + $t(' (muted)')">{{ b.unread > 999 ? "999+" : b.unread }}</span>
							<Icon v-if="b.muted" name="bell-off" :size="13" class="faint mute-icon" />
							<span v-if="b.unread && !b.muted && state.active !== b.id" class="count" :class="{ hl: !b.request && (b.highlights || b.type === 'query') }" :title="countTitle(b)">{{ b.unread > 999 ? "999+" : b.unread }}</span>
							<!-- DMs close in one click (history is kept). Channels ask first, so one stray click doesn't part. -->
							<button v-if="b.type !== 'server'" class="buf-x" :title="b.type === 'channel' ? $t('Leave ') + b.name : $t('Close this conversation (its history is kept)')" @click.stop="b.type === 'channel' ? leaveAsk(b) : closeBuf(b)"><Icon name="x" :size="13" /></button>
						</div>
					</template>
					<!-- Notify list (/notify, or right-click someone → Add to notify list): who's online right now. -->
					<template v-if="notifyList(g).length">
						<div class="section-label row sec-head" :title="secCollapsed(g.net.id, 'Notify list') ? $t('Show notify list') : $t('Hide notify list')" @click="toggleSection(g.net.id, 'Notify list')">
							<Icon name="chevron-down" :size="12" class="sec-chev" :class="{ shut: secCollapsed(g.net.id, 'Notify list') }" />
							<span class="grow">{{ $t("Notify list · {online}/{total} online", { online: notifyList(g).filter((x) => x.online).length, total: notifyList(g).length }) }}</span>
							<button v-if="!secCollapsed(g.net.id, 'Notify list')" class="btn ghost sm dm-close" style="padding: 0 0.4em; font-size: 0.95em; text-transform: none; letter-spacing: 0" :title="$t('Add or remove people')" @click.stop="openModal('notifylist', { netId: g.net.id })">{{ $t("Edit…") }}</button>
						</div>
						<template v-if="!secCollapsed(g.net.id, 'Notify list')">
							<div
								v-for="x in notifyList(g)"
								:key="x.nick"
								class="buf-item notify-item"
								:class="{ offline: !x.online }"
								:title="x.online ? $t('{nick} is online — click to message', { nick: x.nick }) : x.online === false ? $t('{nick} is offline', { nick: x.nick }) : $t('{nick}: not known yet', { nick: x.nick })"
								@click="openNotifyDM(g, x.nick)"
								@contextmenu.prevent="openUserMenu($event, g.net.id, x.nick, null)"
							>
								<Avatar :nick="x.nick" :user="getUser(g.net.id, x.nick)" :size="24" presence />
								<span class="name" :style="customNickColor(x.nick) ? { color: customNickColor(x.nick) } : null">{{ x.nick }}</span>
							</div>
						</template>
					</template>
					<component :is="c" v-for="(c, i) in addonSections" :key="'addon' + i" :net="g.net" :collapsed="(label) => secCollapsed(g.net.id, label)" :toggle="(label) => toggleSection(g.net.id, label)" />
				</template>
			</div>
			<div v-if="!sidebarTree.length" class="muted" style="padding: 1em; font-size: 0.9em">{{ $t("No networks yet.") }}</div>
		</div>
		<div class="sidebar-foot">
			<div v-if="me" class="me-card" :title="state.guest ? $t('Log out') : $t('Your profile')" style="position: relative" @click.stop="meClick">
				<div v-if="meMenu" class="popover menu" style="position: absolute; left: 0; top: auto; bottom: calc(100% + 6px); min-width: 160px; z-index: 50" @click.stop>
					<div class="menu-item" @click="logout"><Icon name="logout" :size="16" /> {{ $t("Log out") }}</div>
				</div>
				<Avatar :nick="me.net.nick" :user="me.user" :size="34" />
				<div class="who">
					<template v-if="state.guest"><b>{{ me.net.nick }}</b></template>
					<template v-else>
						<b>{{ me.user.meta?.["display-name"] || me.net.nick }}</b>
						<span>{{ me.net.nick }} · {{ me.net.name }}</span>
					</template>
				</div>
			</div>
			<div v-else class="grow"></div>
			<button class="icon-btn" title="Themes" @click="openModal('settings', { tab: 'themes' })"><Icon name="palette" /></button>
			<button class="icon-btn" title="Settings" @click="openModal('settings')"><Icon name="settings" /></button>
		</div>

		<Teleport to="body">
			<div v-if="menu" ref="menuEl" class="popover menu" :style="{ left: menu.x + 'px', top: menu.y + 'px', maxHeight: 'calc(100vh - 12px)', overflowY: 'auto', overscrollBehavior: 'contain' }" @click.stop>
				<template v-if="layoutMode === 'tiled'">
					<div class="menu-item" @click="openBeside(menu.buf.id, 'right'); closeMenu()"><Icon name="columns" :size="16" /> {{ $t("Open beside") }}</div>
					<div class="menu-item" @click="openBeside(menu.buf.id, 'bottom'); closeMenu()"><Icon name="rows" :size="16" /> {{ $t("Open below") }}</div>
					<div class="menu-sep"></div>
				</template>
				<div class="menu-item" @click="markRead(menu.buf.id); closeMenu()"><Icon name="check" :size="16" /> {{ $t("Mark as read") }}</div>
				<div v-if="menu.buf.type !== 'server'" class="menu-item" @click="flag(menu.buf, 'pinned'); closeMenu()"><Icon name="pin" :size="16" /> {{ menu.buf.pinned ? $t("Unpin") : $t("Pin") }}</div>
				<div class="menu-item" @click="flag(menu.buf, 'muted'); closeMenu()"><Icon :name="menu.buf.muted ? 'bell' : 'bell-off'" :size="16" /> {{ menu.buf.muted ? $t("Unmute") : $t("Mute") }}</div>
				<template v-if="menu.buf.type === 'server'">
					<div class="menu-sep"></div>
					<div v-if="!state.guest" class="menu-item" @click="startRename(state.networks[menu.buf.netId])"><Icon name="edit" :size="16" /> {{ $t("Rename…") }}</div>
					<div v-if="netIndex(menu.buf.netId) > 0" class="menu-item" @click="moveNetwork(menu.buf.netId, -1); closeMenu()"><Icon name="chevron-down" :size="16" style="transform: rotate(180deg)" /> {{ $t("Move up") }}</div>
					<div v-if="netIndex(menu.buf.netId) < sidebarTree.length - 1" class="menu-item" @click="moveNetwork(menu.buf.netId, 1); closeMenu()"><Icon name="chevron-down" :size="16" /> {{ $t("Move down") }}</div>
					<div v-if="!state.guest" class="menu-item" @click="openModal('network', { netId: menu.buf.netId }); closeMenu()"><Icon name="settings" :size="16" /> {{ $t("Network settings") }}</div>
					<div v-if="!state.guest" class="menu-item" @click="openModal('pastdms', { netId: menu.buf.netId }); closeMenu()"><Icon name="clock" :size="16" /> {{ $t("Past direct messages…") }}</div>
					<div v-if="!state.guest" class="menu-item" @click="openModal('closedms', { netId: menu.buf.netId }); closeMenu()"><Icon name="x" :size="16" /> {{ $t("Close direct messages…") }}</div>
					<div v-if="!state.guest || state.networks[menu.buf.netId]?.account" class="menu-item" @click="openModal('notifylist', { netId: menu.buf.netId }); closeMenu()"><Icon name="bell" :size="16" /> {{ $t("Notify list…") }}</div>
					<div v-if="state.networks[menu.buf.netId]?.oper" class="menu-item" @click="openModal('netinfo', { netId: menu.buf.netId }); closeMenu()"><Icon name="info" :size="16" /> {{ $t("Capabilities & raw log") }}</div>
					<div class="menu-item" @click="send({ t: state.networks[menu.buf.netId]?.status === 'connected' ? 'network-disconnect' : 'network-connect', netId: menu.buf.netId }); closeMenu()">
						<Icon name="plug" :size="16" /> {{ state.networks[menu.buf.netId]?.status === "connected" ? $t("Disconnect") : $t("Connect") }}
					</div>
					<div class="menu-sep"></div>
					<ChatMenuItems :key="menu.buf.id + menu.x + menu.y" sidebar :buffer="menu.buf" @done="closeMenu" />
				</template>
				<template v-else>
					<div v-if="menu.buf.type === 'channel' && !menu.buf.joined" class="menu-item" @click="rejoin(menu.buf); closeMenu()"><Icon name="hash" :size="16" /> {{ $t("Rejoin") }}</div>
					<div v-if="groupPosition(menu.buf.id).index > 0" class="menu-item" @click="moveBuffer(menu.buf.id, -1); closeMenu()"><Icon name="chevron-down" :size="16" style="transform: rotate(180deg)" /> {{ $t("Move up") }}</div>
					<div v-if="groupPosition(menu.buf.id).index < groupPosition(menu.buf.id).size - 1" class="menu-item" @click="moveBuffer(menu.buf.id, 1); closeMenu()"><Icon name="chevron-down" :size="16" /> {{ $t("Move down") }}</div>
					<div class="menu-sep"></div>
					<ChatMenuItems :key="menu.buf.id + menu.x + menu.y" sidebar :buffer="menu.buf" @done="closeMenu" />
					<div class="menu-item danger" @click="closeBuf(menu.buf); closeMenu()"><Icon name="x" :size="16" /> {{ menu.buf.type === "channel" ? $t("Leave & close") : $t("Close") }}</div>
				</template>
			</div>
		</Teleport>
		<div class="sidebar-resize" role="separator" aria-orientation="vertical" tabindex="0" :aria-label="tr('Resize the left panel')" :title="tr('Drag to resize. Double-click to reset.')" :aria-valuemin="SIDEBAR_MIN" :aria-valuemax="SIDEBAR_MAX" :aria-valuenow="Math.round(side?.getBoundingClientRect().width || 0)" @pointerdown="startResize" @dblclick="setWidth(0)" @keydown="resizeKey"></div>
	</aside>
</template>
