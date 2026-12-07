<script>
// Shared cache across all previews
const cache = new Map();
export function fetchPreview(url) {
	if (!cache.has(url)) {
		cache.set(
			url,
			fetch("/api/preview?url=" + encodeURIComponent(url))
				.then((r) => (r.ok ? r.json() : { type: "none" }))
				.catch(() => ({ type: "none" })),
		);
	}
	return cache.get(url);
}

export function formatBytes(n) {
	if (!Number.isFinite(n) || n <= 0) return "";
	if (n >= 1073741824) return (n / 1073741824).toFixed(1) + " GB";
	if (n >= 1048576) return (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + " MB";
	if (n >= 1024) return Math.round(n / 1024) + " KB";
	return n + " B";
}
</script>

<script setup>
import { computed, onMounted, ref } from "vue";
import { state, downloadMedia, openMedia } from "../store.js";
import Icon from "./Icon.vue";

// ask: fetch only when clicked (a DM from someone you've never written to: see Message.vue)
const props = defineProps({ url: String, ask: Boolean });
const p = ref(null);
const asked = ref(false);
async function loadAsked() {
	asked.value = true;
	p.value = await fetchPreview(props.url);
}
const forced = ref(false); // user clicked "Show"
const playing = ref(false); // embed started
const failed = ref(false);
const thumbFailed = ref(false);

onMounted(async () => {
	if (!state.server.prefetch || props.ask) return;
	p.value = await fetchPreview(props.url);
});

// Per-user limit (Settings → Appearance → Media), never above the server's own cap.
const limitBytes = computed(() => {
	const user = Number(state.prefs.mediaMaxMB);
	const server = Number(p.value?.serverMaxMB || state.server.mediaMaxMB || 50);
	const mb = user > 0 ? Math.min(user, server) : server;
	return mb * 1048576;
});
const overServerCap = computed(() => p.value?.size && p.value.size > Number(p.value.serverMaxMB || state.server.mediaMaxMB || 50) * 1048576);
const tooBig = computed(() => !!p.value?.size && p.value.size > limitBytes.value);
// Server-made thumbnail (config "thumbnails": true): far smaller than the original on phones.
const thumbBroken = ref(false);
const cardThumbFailed = ref(false); // the small server-made picture on a web page card failed: use the original
const thumbSrc = computed(() => {
	const m = p.value?.media;
	if (!state.server?.thumbnails || !m || thumbBroken.value || p.value.type !== "image") return null;
	if (/\.gif(\?|$)/i.test(m) || p.value.mime === "image/gif") return null; // keep animations
	const src = m.startsWith("/media?url=") ? decodeURIComponent(m.slice(11)) : m;
	const w = { small: 320, medium: 640, large: 960 }[state.prefs.mediaSize] || 640;
	return `/thumb?w=${w}&src=${encodeURIComponent(src)}`;
});
function imgError() {
	if (thumbSrc.value) thumbBroken.value = true;
	else failed.value = true;
}
const show = computed(() => forced.value || (state.prefs.autoExpandMedia && !tooBig.value));
const ratio = computed(() => (p.value?.width && p.value?.height ? `${p.value.width} / ${p.value.height}` : null));
const sizeText = computed(() => formatBytes(p.value?.size));
const kindLabel = computed(() => ({ image: "image", video: "video", audio: "audio" })[p.value?.type] || "file");

function zoom(src, e) {
	openMedia(src, props.url, e?.currentTarget);
}
const fileIcon = computed(() => {
	const m = p.value?.mime || "";
	if (m.includes("pdf")) return "📄";
	if (m.includes("zip") || m.includes("compressed") || m.includes("tar")) return "🗜️";
	if (m.startsWith("text/")) return "📝";
	return "📎";
});
</script>

<template>
	<div v-if="ask && !asked && state.server.prefetch" class="media-gate">
		<Icon name="eye-off" :size="15" />
		<span class="faint">{{ $t("Preview not loaded: loading it would let the sender know you've seen this") }}</span>
		<button class="btn sm" @click="loadAsked">{{ $t("Show preview") }}</button>
	</div>
	<template v-if="p && p.type !== 'none' && !failed">
		<!-- images / video / audio -->
		<template v-if="['image', 'video', 'audio'].includes(p.type)">
			<div v-if="!show || overServerCap" class="media-gate">
				<Icon :name="p.type === 'image' ? 'image' : 'paperclip'" :size="15" />
				<span>{{ p.name || (p.type === "image" ? $t("Image") : p.type === "video" ? $t("Video") : $t("Audio")) }}<template v-if="sizeText"> · {{ sizeText }}</template></span>
				<button v-if="!overServerCap" class="btn sm" @click="forced = true">{{ $t("Show {what}", { what: kindLabel }) }}</button>
				<a class="btn sm ghost" :href="url" target="_blank" rel="noopener noreferrer">{{ $t("Open") }}</a>
				<span v-if="overServerCap" class="faint" style="font-size: 0.8em">{{ $t("larger than this server's preview limit") }}</span>
			</div>
			<span v-else-if="p.type === 'image'" class="media-wrap">
			<img
				class="preview-media thumb"
				:src="thumbSrc || p.media"
				:title="$t('Click to enlarge') + (p.width ? ` (${p.width}×${p.height})` : '')"
				:style="ratio ? { aspectRatio: ratio } : null"
				:width="p.width || null"
				:height="p.height || null"
				alt=""
				loading="lazy"
				:data-lb-src="p.media"
				:data-lb-href="url"
				@click="zoom(p.media, $event)"
				@error="imgError"
			/>
				<button class="media-dl" :title="$t('Download')" @click.stop="downloadMedia(p.media, url)"><Icon name="download" :size="15" /></button>
			</span>
			<video v-else-if="p.type === 'video'" class="preview-media" :src="p.media" controls preload="metadata" playsinline @error="failed = true"></video>
			<audio v-else class="preview-audio" :src="p.media" controls preload="none"></audio>
		</template>

		<!-- other files -->
		<a v-else-if="p.type === 'file'" class="preview-file" :href="url" target="_blank" rel="noopener noreferrer">
			<span class="pf-icon">{{ fileIcon }}</span>
			<span class="pf-body">
				<b>{{ p.name || url }}</b>
				<span class="faint">{{ [p.mime, sizeText].filter(Boolean).join(" · ") }}</span>
			</span>
			<Icon name="download" :size="16" />
		</a>

		<!-- web pages -->
		<div v-else-if="p.type === 'link'" class="preview-card" :class="{ 'has-embed': p.embed }" :style="p.themeColor ? { borderLeftColor: p.themeColor } : null">
			<div class="p-body">
				<div class="p-site">{{ p.siteName }}</div>
				<a class="p-title" :href="url" target="_blank" rel="noopener noreferrer">{{ p.title || url }}</a>
				<div v-if="p.description && !p.embed" class="p-desc">{{ p.description }}</div>
				<!-- YouTube / Vimeo: thumbnail first; the player only loads when clicked -->
				<div v-if="p.embed" class="embed-box">
					<iframe
						v-if="playing"
						:src="p.embed.src"
						allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
						allowfullscreen
						referrerpolicy="strict-origin-when-cross-origin"
					 :title="$t('Video player')"
					></iframe>
					<button v-else class="embed-thumb" :title="$t('Play (loads {site})', { site: p.embed.provider === 'youtube' ? 'YouTube' : 'Vimeo' })" @click="playing = true">
						<img v-if="p.image && !thumbFailed" :src="p.image" alt="" loading="lazy" @error="thumbFailed = true" />
						<span class="play">▶</span>
					</button>
				</div>
				<video v-else-if="p.video && show" class="preview-media" style="margin-top: 0.5em" :src="p.video" controls preload="metadata" playsinline></video>
			</div>
			<img v-if="p.image && !p.embed" class="p-thumb" :src="(!cardThumbFailed && p.thumb) || p.image" alt="" loading="lazy" :data-lb-src="p.image" :data-lb-href="url" @click="zoom(p.image, $event)" @error="cardThumbFailed || !p.thumb ? (p.image = null) : (cardThumbFailed = true)" />
		</div>
	</template>
</template>
