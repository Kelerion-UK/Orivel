<script setup>
import { t } from "../lib/i18n.js";
const STATUS = { connected: /* i18n */ "connected", connecting: /* i18n */ "connecting", disconnected: /* i18n */ "disconnected", registering: /* i18n */ "registering" };
import { computed, ref, onMounted, onUnmounted } from "vue";
import { state, openModal, getUser, savePrefs, send, openUserMenu, openChatMenu } from "../store.js";
import { call, callsSupported, canCallFrom, videoSupported, startCall } from "../lib/calls.js";
import { menuAlert } from "../lib/menu-alert.js";
import Icon from "./Icon.vue";
import Avatar from "./Avatar.vue";
import RichText from "./RichText.vue";
import MessageList from "./MessageList.vue";
import Composer from "./Composer.vue";
import MemberList from "./MemberList.vue";

// frame: "tile" (header drags the pane to another spot) or "float" (header moves the window)
const props = defineProps({ buffer: { type: Object, required: true }, frame: { type: String, default: "" } });
// The ☰ button changes colour when something new waits in another conversation (the list is hidden on a phone)
const menuAlertClass = computed(() => {
	const a = menuAlert(Object.values(state.buffers), state.active);
	return a ? "alert-" + a : null;
});
const emit = defineEmits(["head-pointerdown"]);
function onHeadDragStart(e) {
	if (props.frame !== "tile") return;
	e.dataTransfer.effectAllowed = "move";
	e.dataTransfer.setData("application/x-orivel-buffer", props.buffer.id);
	e.dataTransfer.setData("text/plain", props.buffer.name);
}
function onHeadPointerDown(e) {
	if (props.frame !== "float" || e.button !== 0 || e.target.closest("button, a, input, .topic, .avatar")) return;
	emit("head-pointerdown", e);
}
const net = computed(() => state.networks[props.buffer.netId]);
const peer = computed(() => (props.buffer.type === "query" ? getUser(props.buffer.netId, props.buffer.name) : null));
// On a phone the member list covers the chat, so it's only shown when asked for (and not
// remembered); the desktop preference is left alone.
const narrow = ref(matchMedia("(max-width: 760px)").matches);
matchMedia("(max-width: 760px)").addEventListener?.("change", (e) => (narrow.value = e.matches));
// A narrow pane or window (Layout: tiled, floating) opens the member list over the chat, like a phone
const wrap = ref(null);
const compact = ref(false);
const membersHere = ref(false);
let ro;
onMounted(() => {
	if (!props.frame || !wrap.value) return;
	ro = new ResizeObserver(([e]) => (compact.value = e.contentRect.width < 720));
	ro.observe(wrap.value);
});
onUnmounted(() => ro?.disconnect());
const showMembers = computed(() => props.buffer.type === "channel" && (narrow.value ? !!state.ui.membersOpen : compact.value ? membersHere.value : state.prefs.showMemberList));
const topicExpanded = ref(false);
const composer = ref(null);

function toggleMembers() {
	if (narrow.value) {
		state.ui.membersOpen = !state.ui.membersOpen;
		return;
	}
	if (compact.value) {
		membersHere.value = !membersHere.value;
		return;
	}
	state.prefs.showMemberList = !state.prefs.showMemberList;
	savePrefs();
}

const subtitle = computed(() => {
	const b = props.buffer;
	if (b.type === "channel") return b.topic;
	if (b.type === "query") {
		const u = peer.value;
		if (!u) return "";
		const bits = [];
		if (u.meta?.["display-name"]) bits.push(u.meta["display-name"]);
		if (u.meta?.pronouns) bits.push(u.meta.pronouns);
		if (u.online === false) bits.push("offline");
		else if (u.away) bits.push("away: " + u.away);
		if (u.meta?.status) bits.push(u.meta.status);
		if (u.account) bits.push("account " + u.account);
		return bits.join(" · ");
	}
	const n = net.value;
	return n ? `${t(STATUS[n.status] || n.status)}${n.config ? ` · ${n.config.host}:${n.config.port}${n.config.tls ? " (TLS)" : ""}` : ""}` : "";
});

function openPeer(e) {
	if (peer.value) state.ui.userCard = { netId: props.buffer.netId, nick: peer.value.nick, x: e.clientX, y: e.clientY + 10 };
}

// Files dragged over the chat: dropping on the messages sends them now; the message box attaches instead
const dragging = ref(0);
const overBox = ref(false);
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
function onDragEnter(e) {
	if (hasFiles(e)) dragging.value++;
}
function onDragLeave(e) {
	if (hasFiles(e)) dragging.value = Math.max(0, dragging.value - 1);
}
function onDragOver(e) {
	if (!hasFiles(e)) return;
	e.preventDefault();
	e.dataTransfer.dropEffect = "copy";
}
function onDrop(e) {
	resetDrag();
	if (!hasFiles(e)) return;
	e.preventDefault();
	composer.value?.handleFiles(e.dataTransfer.files, { post: true });
}
const resetDrag = () => {
	dragging.value = 0;
	overBox.value = false;
};
onMounted(() => window.addEventListener("orivel-drag-end", resetDrag));
onUnmounted(() => window.removeEventListener("orivel-drag-end", resetDrag));

// iOS never sends contextmenu: press and hold the header for the conversation's menu
let headPress = null;
function headTouchStart(e) {
	headTouchEnd();
	if (e.touches.length !== 1 || e.target.closest("button, a, .avatar")) return;
	const { clientX, clientY } = e.touches[0];
	const target = e.target;
	headPress = setTimeout(() => {
		navigator.vibrate?.(12);
		openChatMenu({ clientX, clientY, target, preventDefault() {} }, props.buffer.id);
	}, 480);
}
function headTouchEnd() {
	clearTimeout(headPress);
}
onUnmounted(headTouchEnd);

// A first DM from a stranger (server setting "dmRequests")
function answerRequest(what) {
	const { netId, id: bufId, name } = props.buffer;
	if (what === "accept") return send({ t: "buffer-flag", netId, bufId, flag: "request", value: false });
	if (what === "ignore") send({ t: "send", netId, bufId, text: "/ignore " + name });
	send({ t: "buffer-clear", netId, bufId });
	send({ t: "close", netId, bufId });
}

// Everything right-click offers, for those who never right-click
function moreMenu(e) {
	const r = e.currentTarget.getBoundingClientRect();
	state.ui.userCard = null;
	state.ui.userMenu = null;
	state.ui.chatMenu = { bufId: props.buffer.id, x: r.right - 220, y: r.bottom + 4 };
}
</script>

<template>
	<div ref="wrap" class="chat-wrap" :class="{ compact }">
	<section class="chat" @dragenter="onDragEnter" @dragleave="onDragLeave" @dragover="onDragOver" @drop="onDrop">
		<div v-if="dragging" class="drop-overlay" :class="{ dim: overBox }">
			<div v-if="!overBox" class="drop-card">
				<Icon name="upload" :size="28" />
				<b>{{ buffer.type === "server" ? $t("Drop on the message box to attach") : $t("Drop to send to {name}", { name: buffer.name }) }}</b>
				<span>{{ $t("or drop on the message box to add a message first") }}</span>
			</div>
		</div>
		<header class="chat-head" :class="{ 'frame-grip': frame }" :draggable="frame === 'tile'" @dragstart="onHeadDragStart" @pointerdown="onHeadPointerDown" @contextmenu="openChatMenu($event, buffer.id)" @touchstart.passive="headTouchStart" @touchmove.passive="headTouchEnd" @touchend="headTouchEnd" @touchcancel="headTouchEnd">
			<button class="icon-btn mobile-only menu-btn" :class="menuAlertClass" :title="menuAlertClass === 'alert-hl' ? $t('Menu: new direct messages or mentions') : menuAlertClass === 'alert-new' ? $t('Menu: new messages') : $t('Menu')" @click="state.ui.sidebarOpen = true"><Icon name="menu" /></button>
			<Avatar v-if="buffer.type === 'query'" :nick="buffer.name" :user="peer" :size="32" presence style="cursor: pointer" @click="openPeer" @contextmenu="openUserMenu($event, buffer.netId, buffer.name, buffer.id)" />
			<span v-else-if="buffer.type === 'channel' && buffer.avatar" class="avatar" style="width: 32px; height: 32px"><img class="face" :src="buffer.avatar" alt="" style="border-radius: 9px" /></span>
			<div class="title">
				<Icon v-if="buffer.type === 'server'" name="server" :size="18" class="faint" />
				{{ buffer.type === "server" ? net?.name : buffer.type === "channel" ? buffer.name : peer?.meta?.["display-name"] || buffer.name }}
				<span v-if="peer?.bot" class="bot-tag">{{ $t("BOT") }}</span>
			</div>
			<div class="topic" :title="buffer.topic" :style="topicExpanded ? 'white-space: normal' : ''" @click="topicExpanded = !topicExpanded">
				<RichText v-if="buffer.type === 'channel'" :text="subtitle" :net-id="buffer.netId" />
				<template v-else>{{ subtitle }}</template>
			</div>
			<div class="tools">
				<span v-if="buffer.type === 'channel' && buffer.joined" class="chip desktop-only" :title="buffer.modes">{{ buffer.memberCount }} <Icon name="users" :size="12" /></span>
				<span v-if="buffer.type === 'channel' && !buffer.joined" class="chip">{{ $t("not joined") }}</span>
				<button v-if="buffer.type === 'query' && state.server.calls && !state.guest && callsSupported() && canCallFrom(buffer.netId) && call.status === 'idle'" class="icon-btn" :title="$t('Voice call')" @click="startCall(buffer.netId, buffer.name)"><Icon name="phone" /></button>
				<button v-if="buffer.type === 'query' && !state.guest && videoSupported() && canCallFrom(buffer.netId) && call.status === 'idle'" class="icon-btn" :title="$t('Video call')" @click="startCall(buffer.netId, buffer.name, true)"><Icon name="video" /></button>
				<button class="icon-btn" :title="$t('Search this conversation')" @click="openModal('search', { bufId: buffer.id })"><Icon name="search" /></button>
				<button v-if="buffer.type === 'server' && state.networks[buffer.netId]?.oper" class="icon-btn" :title="$t('Capabilities & raw log')" @click="openModal('netinfo', { netId: buffer.netId })"><Icon name="terminal" /></button>
				<button v-if="buffer.type === 'server'" class="icon-btn" :title="$t('Browse channels')" @click="openModal('chanlist', { netId: buffer.netId })"><Icon name="list" /></button>
				<button v-if="buffer.type === 'channel'" class="icon-btn" :class="{ active: showMembers }" :title="$t('Members')" @click="toggleMembers"><Icon name="users" /></button>
				<button v-if="buffer.type === 'channel' && !buffer.joined" class="btn sm primary" @click="send({ t: 'send', netId: buffer.netId, bufId: buffer.id, text: '/join ' + buffer.name })">{{ $t("Join") }}</button>
				<button class="icon-btn" :title="$t('More: this conversation’s options')" :aria-label="$t('More: this conversation’s options')" @click="moreMenu"><Icon name="more" /></button>
				<slot name="frame" />
			</div>
		</header>
		<div v-if="buffer.request" class="request-bar">
			<span class="grow">{{ $t("{name} hasn't chatted with you before. They aren't told whether you've seen this.", { name: buffer.name }) }}</span>
			<button class="btn sm primary" @click="answerRequest('accept')">{{ $t("Accept") }}</button>
			<button class="btn sm" @click="answerRequest('delete')">{{ $t("Delete") }}</button>
			<button class="btn sm danger" @click="answerRequest('ignore')">{{ $t("Ignore them") }}</button>
		</div>
		<MessageList :buffer="buffer" />
		<Composer ref="composer" :buffer="buffer" @drop-hover="overBox = $event" />
	</section>
	<div v-if="showMembers && (narrow || compact)" class="sidebar-scrim" style="z-index: 29" @click="narrow ? (state.ui.membersOpen = false) : (membersHere = false)"></div>
	<MemberList v-if="showMembers" :buffer="buffer" />
	</div>
</template>

<style scoped>
.request-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5em; padding: 0.5em 0.9em; border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.2)); font-size: 0.92em; }
.request-bar .grow { min-width: 14em; }
</style>
