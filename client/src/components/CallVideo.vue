<script setup>
// The picture for a video call: the other person large, you small in the corner. Shown only while a video call
// is connecting or going on; mute, camera and hang-up are in the bar above (CallBar.vue).
// It floats over the chat and can be dragged out of the way (so the conversation stays readable), made big to
// fill the window, or sent full screen.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { call, media } from "../lib/calls.js";
import Icon from "./Icon.vue";

const remote = ref(null);
const local = ref(null);
const panel = ref(null);
watch([remote, () => media.remote], () => remote.value && (remote.value.srcObject = media.remote), { flush: "post" });
watch([local, () => media.local], () => local.value && (local.value.srcObject = media.local), { flush: "post" });

const BAR = 44; // the call bar above
const MARGIN = 8;
const maximised = ref(false);
const full = ref(false);
const pos = ref(load());
const drag = ref(null);

const width = () => Math.min(360, window.innerWidth - MARGIN * 2);
function load() {
	try {
		const p = JSON.parse(localStorage.getItem("orivel-callvideo") || "null");
		if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
	} catch {}
	return null;
}
/** Keep the whole panel on screen, whatever the window did since. */
function clamp(p) {
	const w = width();
	const h = (w * 3) / 4;
	return { x: Math.max(0, Math.min(window.innerWidth - w, p.x)), y: Math.max(BAR, Math.min(window.innerHeight - h, p.y)) };
}
const at = computed(() => clamp(pos.value || { x: window.innerWidth - width() - MARGIN, y: BAR + MARGIN }));
const style = computed(() => (maximised.value || full.value ? null : { left: at.value.x + "px", top: at.value.y + "px", width: width() + "px" }));

function down(e) {
	if (maximised.value || full.value || e.button > 0 || e.target.closest("button")) return;
	drag.value = { dx: e.clientX - at.value.x, dy: e.clientY - at.value.y };
	panel.value.setPointerCapture(e.pointerId);
}
function move(e) {
	if (drag.value) pos.value = clamp({ x: e.clientX - drag.value.dx, y: e.clientY - drag.value.dy });
}
function up() {
	if (!drag.value) return;
	drag.value = null;
	try {
		localStorage.setItem("orivel-callvideo", JSON.stringify(pos.value));
	} catch {}
}
function toggleFull() {
	if (document.fullscreenElement) document.exitFullscreen?.();
	else panel.value?.requestFullscreen?.().catch(() => {});
}
const onFs = () => (full.value = document.fullscreenElement === panel.value);
const onResize = () => pos.value && (pos.value = clamp(pos.value));
onMounted(() => {
	document.addEventListener("fullscreenchange", onFs);
	window.addEventListener("resize", onResize);
});
onBeforeUnmount(() => {
	document.removeEventListener("fullscreenchange", onFs);
	window.removeEventListener("resize", onResize);
});
watch(() => call.status, (s) => s === "idle" && (maximised.value = false));
</script>

<template>
	<div v-if="call.video && (call.status === 'connecting' || call.status === 'active')" ref="panel" class="call-video" :class="{ waiting: !media.remote, max: maximised, full, dragging: !!drag }" :style="style" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @dblclick="maximised = !maximised">
		<video ref="remote" class="call-remote" autoplay playsinline muted></video>
		<video ref="local" class="call-self" :class="{ off: call.cameraOff }" autoplay playsinline muted></video>
		<span v-if="!media.remote" class="call-wait">{{ $t("Waiting for {name}'s camera…", { name: call.peer }) }}</span>
		<div class="call-tools">
			<button class="call-tool" :title="maximised ? $t('Make smaller') : $t('Make bigger')" @click="maximised = !maximised"><Icon :name="maximised ? 'minimize' : 'maximize'" :size="16" /></button>
			<button class="call-tool" :title="full ? $t('Leave full screen') : $t('Full screen')" @click="toggleFull"><Icon :name="full ? 'minimize' : 'expand'" :size="16" /></button>
		</div>
		<span v-if="!maximised && !full" class="call-grip" aria-hidden="true">⠿</span>
	</div>
</template>

<style scoped>
/* The sound plays from the call's own audio element, so these videos are muted (no echo, no double sound). */
.call-video { position: fixed; z-index: 55; aspect-ratio: 4 / 3; background: #000; border-radius: var(--radius); overflow: hidden; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45); cursor: grab; touch-action: none; user-select: none; }
.call-video.dragging { cursor: grabbing; }
.call-video.max { inset: 44px 0 0 0; width: auto; aspect-ratio: auto; border-radius: 0; cursor: default; z-index: 54; }
.call-video.full { inset: 0; width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; cursor: default; }
.call-remote { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.max .call-remote, .full .call-remote { object-fit: contain; }
.call-self { position: absolute; right: 6px; bottom: 6px; width: 28%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.5); transform: scaleX(-1); background: #222; pointer-events: none; }
.max .call-self, .full .call-self { width: min(22%, 220px); right: 12px; bottom: 12px; }
.call-self.off { opacity: 0.25; }
.call-wait { position: absolute; inset: 0; display: grid; place-items: center; color: #ddd; font-size: 0.9em; text-align: center; padding: 1em; pointer-events: none; }
.call-tools { position: absolute; top: 6px; right: 6px; display: flex; gap: 6px; }
.call-tool { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 50%; background: rgba(0, 0, 0, 0.55); color: #fff; cursor: pointer; }
.call-tool:hover { background: rgba(0, 0, 0, 0.8); }
.call-grip { position: absolute; top: 6px; left: 8px; color: rgba(255, 255, 255, 0.7); font-size: 18px; line-height: 1; text-shadow: 0 0 3px #000; pointer-events: none; }
</style>
