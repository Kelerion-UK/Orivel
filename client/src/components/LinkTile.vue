<script setup>
// One link in Search → Links: a picture tile for images, a small card for anything else.
import { computed, onMounted, ref } from "vue";
import { state, isImageUrl } from "../store.js";
import { fetchPreview, formatBytes } from "./LinkPreview.vue";
import { nickStyle } from "../lib/format.js";
import { formatTime } from "../lib/time.js";
import Icon from "./Icon.vue";

// gate: a DM from someone you've never written to. Nothing is fetched until you click (as in chat).
const props = defineProps({ url: String, nick: String, time: Number, gate: Boolean });
const emit = defineEmits(["zoom", "jump"]);
const p = ref(null);
const broken = ref(false);
const allowed = ref(!props.gate);

async function load() {
	allowed.value = true;
	if (state.server.prefetch) p.value = await fetchPreview(props.url);
}
onMounted(() => allowed.value && load());

const name = computed(() => {
	try {
		const u = new URL(props.url);
		const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "");
		return { host: u.host, file: last || u.host };
	} catch {
		return { host: "", file: props.url };
	}
});
const image = computed(() => allowed.value && !broken.value && p.value?.type === "image");
const picture = computed(() => {
	if (!allowed.value || broken.value || !p.value) return null;
	const m = p.value.type === "image" ? p.value.media : p.value.image;
	if (!m) return null;
	const src = m.startsWith("/media?url=") ? decodeURIComponent(m.slice(11)) : m;
	if (state.server?.thumbnails && !/\.gif(\?|$)/i.test(src) && p.value.mime !== "image/gif") return `/thumb?w=320&src=${encodeURIComponent(src)}`;
	return m;
});
const full = computed(() => p.value?.media || props.url);
const kind = computed(() => {
	const t = p.value?.type;
	if (t === "video") return "video";
	if (t === "audio") return "mic";
	if (t === "page" || t === "link") return "globe";
	return isImageUrl(props.url) ? "image" : "paperclip";
});

function click(e) {
	if (!allowed.value) return load();
	if (image.value) return emit("zoom", { src: full.value, href: props.url, el: e.currentTarget });
	window.open(props.url, "_blank", "noopener,noreferrer");
}
</script>

<template>
	<div class="tile" :class="{ pic: image && picture }" :data-src="image && picture ? full : null" :title="url" @click="click">
		<img v-if="picture" class="tile-img" :src="picture" alt="" loading="lazy" @error="broken = true" />
		<div v-else class="tile-icon">
			<Icon :name="allowed ? kind : 'eye-off'" :size="26" />
			<span v-if="!allowed" class="faint" style="font-size: 0.8em">{{ $t("Click to load") }}</span>
		</div>
		<div class="tile-meta">
			<div v-if="!image || !picture" class="tile-title">{{ p?.title || name.file }}</div>
			<div class="tile-sub">
				<b :style="nickStyle(nick)">{{ nick }}</b>
				<span>{{ formatTime(time) }}</span>
				<span v-if="p?.size">{{ formatBytes(p.size) }}</span>
				<span v-else-if="!image || !picture" class="ellipsis">{{ name.host }}</span>
			</div>
		</div>
		<button class="tile-jump" :title="$t('Show in the conversation')" @click.stop="emit('jump')"><Icon name="speech" :size="14" /></button>
	</div>
</template>

<style scoped>
.tile { position: relative; display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--bg-2, rgba(127, 127, 127, 0.06)); cursor: pointer; min-height: 150px; }
.tile:hover { border-color: var(--accent); }
.tile-img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; display: block; background: rgba(127, 127, 127, 0.12); }
.tile-icon { flex: 1; display: flex; flex-direction: column; gap: 0.4em; align-items: center; justify-content: center; color: var(--text-muted); min-height: 90px; }
.tile-meta { padding: 0.4em 0.55em 0.45em; font-size: 0.8em; min-width: 0; }
.tile.pic .tile-meta { position: absolute; left: 0; right: 0; bottom: 0; background: linear-gradient(transparent, rgba(0, 0, 0, 0.75)); color: #fff; padding-top: 1.4em; }
.tile.pic .tile-sub span { color: rgba(255, 255, 255, 0.8); }
.tile-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; margin-bottom: 0.2em; }
.tile-sub { display: flex; gap: 0.5em; white-space: nowrap; overflow: hidden; }
.tile-sub span { color: var(--text-muted); }
.ellipsis { overflow: hidden; text-overflow: ellipsis; }
.tile-jump { position: absolute; top: 6px; right: 6px; border: 0; border-radius: 6px; padding: 4px; background: rgba(0, 0, 0, 0.55); color: #fff; cursor: pointer; opacity: 0; transition: opacity 0.12s; }
.tile:hover .tile-jump, .tile-jump:focus-visible { opacity: 1; }
@media (hover: none) { .tile-jump { opacity: 1; } }
</style>
