<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { nickHue, initials } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { state } from "../store.js";
import { retryUrl } from "../lib/self-profile.js";

const props = defineProps({
	nick: { type: String, default: "?" },
	user: { type: Object, default: null },
	size: { type: Number, default: 36 },
	presence: { type: Boolean, default: false },
	src: { type: String, default: null },
	/** Click to see the picture full-size (only when there is a real one, not generated initials). */
	zoom: { type: Boolean, default: false },
});

const failed = ref(false);
const attempt = ref(0);
const baseUrl = computed(() => props.src || props.user?.avatar || null);
const url = computed(() => retryUrl(baseUrl.value, attempt.value));
// One failed load (the server mid-update, a dropped connection) used to leave the initials showing until the
// page was refreshed. Try again a few times, and as soon as the connection is back.
let tries = 0;
let timer = null;
watch(baseUrl, () => {
	failed.value = false;
	tries = 0;
	attempt.value = 0;
});
function onError() {
	failed.value = true;
	clearTimeout(timer);
	if (tries < 3) timer = setTimeout(() => ((attempt.value = tries), (failed.value = false)), [2000, 8000, 30000][tries++]);
}
watch(
	() => state.socket,
	(s) => {
		if (s === "online" && failed.value) {
			attempt.value = ++tries;
			failed.value = false;
		}
	},
);
onBeforeUnmount(() => clearTimeout(timer));

const label = computed(() => props.user?.meta?.["display-name"] || props.nick);
const bg = computed(() => {
	const h = nickHue(props.nick);
	return `linear-gradient(135deg, hsl(${h} 62% 52%), hsl(${(h + 40) % 360} 62% 42%))`;
});
const presenceClass = computed(() => {
	const u = props.user;
	if (!u) return null;
	if (u.online === false) return "offline";
	if (u.away) return "away";
	return "online";
});
const showImg = computed(() => url.value && !failed.value && state.prefs.showAvatars !== false);
const canZoom = computed(() => props.zoom && !!showImg.value);
const title = computed(() => (canZoom.value ? t("Click to enlarge") : props.user?.avatarSource === "irccloud" ? t("IRCCloud avatar") : null));
function enlarge() {
	if (!canZoom.value) return;
	state.ui.lightboxAvatar = true;
	state.ui.lightbox = url.value;
}
</script>

<template>
	<span class="avatar" :class="{ zoomable: canZoom }" :style="{ width: `calc(${size}px * var(--ui-scale, 1))`, height: `calc(${size}px * var(--ui-scale, 1))` }" :title="title" @click="enlarge">
		<img v-if="showImg" class="face" :src="url" :alt="label" loading="lazy" referrerpolicy="no-referrer" @error="onError" />
		<span v-else class="face" :style="{ background: bg, fontSize: `calc(${size * 0.38}px * var(--ui-scale, 1))` }">{{ initials(label) }}</span>
		<span v-if="presence && presenceClass" class="presence" :class="presenceClass"></span>
	</span>
</template>
