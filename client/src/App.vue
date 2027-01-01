<script setup>
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, ref, watch } from "vue";
// Dialogs used now and then load when first opened, so the app starts with a smaller bundle
import { state, activeBuffer, totalUnread, flatBufferOrder, setActive, openModal, closeModal, downloadMedia, brandName, layoutMode, initLayout, lightboxStep } from "./store.js";
import { layout } from "./lib/layout.js";
import Login from "./components/Login.vue";
import Sidebar from "./components/Sidebar.vue";
import ChatView from "./components/ChatView.vue";
import TileNode from "./components/TileNode.vue";
import FloatingLayout from "./components/FloatingLayout.vue";
const NetworkForm = defineAsyncComponent(() => import("./components/NetworkForm.vue"));
const SettingsModal = defineAsyncComponent(() => import("./components/SettingsModal.vue"));
import QuickSwitcher from "./components/QuickSwitcher.vue";
const SearchModal = defineAsyncComponent(() => import("./components/SearchModal.vue"));
const ChannelBrowser = defineAsyncComponent(() => import("./components/ChannelBrowser.vue"));
import ChannelPanel from "./components/ChannelPanel.vue";
const NetworkInfo = defineAsyncComponent(() => import("./components/NetworkInfo.vue"));
import UserCard from "./components/UserCard.vue";
import Icon from "./components/Icon.vue";
const HistoryUnlock = defineAsyncComponent(() => import("./components/HistoryUnlock.vue"));
import UserMenu from "./components/UserMenu.vue";
import ChatMenu from "./components/ChatMenu.vue";
import CallBar from "./components/CallBar.vue";
const CallVideo = defineAsyncComponent(() => import("./components/CallVideo.vue"));
import { call } from "./lib/calls.js";
import ChannelPrompt from "./components/ChannelPrompt.vue";
import { addonWindow } from "./lib/addons.js";
const CloseDMs = defineAsyncComponent(() => import("./components/CloseDMs.vue"));
const PastDMs = defineAsyncComponent(() => import("./components/PastDMs.vue"));
import NotifyPopups from "./components/NotifyPopups.vue";
const SelectText = defineAsyncComponent(() => import("./components/SelectText.vue"));
const NotifyList = defineAsyncComponent(() => import("./components/NotifyList.vue"));

const modal = computed(() => state.ui.modal);

// Switching to tiled or floating starts from the conversation that's open
watch([layoutMode, () => state.user, () => !!activeBuffer.value], () => state.user && initLayout(), { immediate: true });

// Window title with unread counts
watch(
	() => [totalUnread.value, activeBuffer.value?.name, brandName()], // the name arrives after the first title
	() => {
		const { highlights, unread } = totalUnread.value;
		const n = highlights + unread;
		document.title = (n ? `(${n}) ` : "") + (activeBuffer.value && activeBuffer.value.type !== "server" ? activeBuffer.value.name + " · " : "") + brandName();
		// Same number on the installed app's icon (where the Badging API exists)
		if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
	},
	{ immediate: true, deep: true },
);

function reload() {
	location.reload();
}

// Admins only: a newer release is out (until dismissed for that version; Settings → Help & about keeps it)
const releaseDismissed = ref(localStorage.getItem("orivel.releaseDismissed") || "");
const releaseBanner = computed(() => {
	const v = state.server?.newRelease?.version;
	return v && v !== releaseDismissed.value ? v : null;
});
function dismissRelease() {
	releaseDismissed.value = state.server.newRelease.version;
	localStorage.setItem("orivel.releaseDismissed", releaseDismissed.value);
}

function cycle(dir, unreadOnly) {
	const order = flatBufferOrder.value;
	if (!order.length) return;
	let i = order.indexOf(state.active);
	for (let n = 0; n < order.length; n++) {
		i = (i + dir + order.length) % order.length;
		const b = state.buffers[order[i]];
		if (!unreadOnly || b.unread || b.highlights) return setActive(order[i]);
	}
}

function onKey(e) {
	if (state.auth !== "authed") return;
	const mod = e.ctrlKey || e.metaKey;
	if (mod && e.key.toLowerCase() === "k") {
		e.preventDefault();
		modal.value === "switcher" ? closeModal() : openModal("switcher");
	} else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
		e.preventDefault();
		openModal("search");
	} else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
		e.preventDefault();
		cycle(e.key === "ArrowUp" ? -1 : 1, e.shiftKey);
	} else if (e.altKey && /^[1-9]$/.test(e.key)) {
		e.preventDefault();
		const id = flatBufferOrder.value[parseInt(e.key, 10) - 1];
		if (id) setActive(id);
	} else if (state.ui.lightbox && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
		e.preventDefault();
		lightboxStep(e.key === "ArrowLeft" ? -1 : 1);
	} else if (e.key === "Escape") {
		if (state.ui.lightbox) state.ui.lightbox = null;
		else if (state.ui.userMenu) state.ui.userMenu = null;
		else if (state.ui.chatMenu) state.ui.chatMenu = null;
		else if (state.ui.userCard) state.ui.userCard = null;
		else if (modal.value) closeModal();
	}
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
	<Login v-if="state.auth === 'anonymous'" />
	<div v-else-if="state.socket === 'refused'" class="login-wrap">
		<div class="muted">{{ $t("Guest chat is already open in too many tabs. Close one, then reload this page.") }}</div>
	</div>
	<div v-else-if="state.auth === 'unknown' || (state.auth === 'authed' && !state.user)" class="login-wrap">
		<div class="muted">{{ $t("Connecting…") }}</div>
	</div>
	<template v-else>
		<div v-if="state.socket !== 'online'" class="conn-banner">{{ $t("Connection to Orivel lost — reconnecting…") }}</div>
		<HistoryUnlock v-else-if="state.historyLock" />
		<div v-else-if="releaseBanner" class="conn-banner" style="background: var(--bg-elevated); color: var(--text); border-bottom: 1px solid var(--accent)">
			{{ $t("Orivel {version} is available for this server.", { version: releaseBanner }) }}
			<button class="btn sm" style="margin-left: 0.6em; padding: 0.1em 0.7em" @click="openModal('settings', { tab: 'about' })">{{ $t("Details") }}</button>
			<button class="btn sm ghost" style="margin-left: 0.3em; padding: 0.1em 0.7em" @click="dismissRelease">{{ $t("Dismiss") }}</button>
		</div>
		<div v-else-if="state.ui.updateAvailable" class="conn-banner" style="background: var(--accent); color: var(--accent-text)">
			{{ $t("Orivel was updated to {version}.", { version: state.ui.updateAvailable }) }}
			<button class="btn sm" style="margin-left: 0.6em; padding: 0.1em 0.7em" @click="reload">{{ $t("Reload to use it") }}</button>
		</div>
		<CallBar />
		<CallVideo />
		<div class="app" :style="call.status !== 'idle' ? { height: 'calc(100dvh - 44px)' } : null">
			<Sidebar />
			<div v-if="state.ui.sidebarOpen" class="sidebar-scrim mobile-only" @click="state.ui.sidebarOpen = false"></div>
			<main class="main" :class="'layout-' + layoutMode">
				<TileNode v-if="layoutMode === 'tiled' && layout.tree" :node="layout.tree" />
				<FloatingLayout v-else-if="layoutMode === 'floating'" />
				<ChatView v-else-if="activeBuffer" :key="activeBuffer.id" :buffer="activeBuffer" />
				<div v-else class="empty">
					<div>
						<img src="/icon.svg" width="64" height="64" alt="" />
						<h2>{{ $t("Welcome to {name}", { name: brandName() }) }}</h2>
						<p>{{ $t("Add a network to get started.") }}</p>
						<button class="btn primary" @click="openModal('network')">{{ $t("Add network") }}</button>
					</div>
				</div>
			</main>
		</div>
		<NetworkForm v-if="modal === 'network'" />
		<SettingsModal v-if="modal === 'settings'" />
		<QuickSwitcher v-if="modal === 'switcher'" />
		<SearchModal v-if="modal === 'search'" />
		<ChannelPanel v-if="modal === 'channel'" />
		<ChannelBrowser v-if="modal === 'chanlist'" />
		<NetworkInfo v-if="modal === 'netinfo'" />
		<CloseDMs v-if="modal === 'closedms'" />
		<PastDMs v-if="modal === 'pastdms'" />
		<NotifyList v-if="modal === 'notifylist'" />
		<component :is="addonWindow(modal)" v-if="addonWindow(modal)" />
		<UserCard v-if="state.ui.userCard" />
		<ChannelPrompt v-if="state.ui.chanPrompt" :key="state.ui.chanPrompt.name + state.ui.chanPrompt.x + state.ui.chanPrompt.y" />
		<UserMenu v-if="state.ui.userMenu" :key="state.ui.userMenu.nick + state.ui.userMenu.x" />
		<ChatMenu v-if="state.ui.chatMenu" :key="state.ui.chatMenu.bufId + state.ui.chatMenu.x + state.ui.chatMenu.y" />
		<div v-if="state.ui.lightbox" class="lightbox" @click="state.ui.lightbox = null">
			<img :src="state.ui.lightbox" alt="" :class="{ 'lb-avatar': state.ui.lightboxAvatar }" @click.stop />
			<template v-if="state.ui.lightboxList.length > 1">
				<button class="lb-nav lb-prev" :disabled="state.ui.lightboxIndex <= 0" :title="$t('Previous (←)')" @click.stop="lightboxStep(-1)"><Icon name="chevron-left" :size="30" /></button>
				<button class="lb-nav lb-next" :disabled="state.ui.lightboxIndex >= state.ui.lightboxList.length - 1" :title="$t('Next (→)')" @click.stop="lightboxStep(1)"><Icon name="chevron-right" :size="30" /></button>
				<div class="lb-count">{{ state.ui.lightboxIndex + 1 }} / {{ state.ui.lightboxList.length }}</div>
			</template>
			<div class="lb-top">
				<div v-if="!state.ui.lightboxAvatar" class="lb-head" @click.stop>
					<b v-if="state.ui.lightboxNick" class="lb-who">{{ state.ui.lightboxNick }}</b>
					<a class="lb-link" :href="state.ui.lightboxHref || state.ui.lightbox" :title="state.ui.lightboxHref || state.ui.lightbox" target="_blank" rel="noopener noreferrer">{{ state.ui.lightboxHref || state.ui.lightbox }}</a>
				</div>
				<div class="lb-bar">
					<button class="btn sm" @click.stop="downloadMedia(state.ui.lightbox, (!state.ui.lightboxAvatar && state.ui.lightboxHref) || state.ui.lightbox)"><Icon name="download" :size="14" /> {{ $t("Download") }}</button>
					<a class="btn sm" :href="(!state.ui.lightboxAvatar && state.ui.lightboxHref) || state.ui.lightbox" target="_blank" rel="noopener" @click.stop>{{ $t("Open original") }}</a>
				</div>
			</div>
		</div>
		<SelectText v-if="state.ui.selectText" />
		<NotifyPopups />
		<div v-if="state.ui.toast" class="toast" :class="state.ui.toast.kind">{{ state.ui.toast.text }}</div>
	</template>
</template>
