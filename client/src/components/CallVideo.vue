<script setup>
// The picture for a video call: the other person large, you small in the corner. Shown only while a video call
// is connecting or going on; the controls are in the bar above (CallBar.vue).
import { ref, watch } from "vue";
import { call, media } from "../lib/calls.js";

const remote = ref(null);
const local = ref(null);
watch([remote, () => media.remote], () => remote.value && (remote.value.srcObject = media.remote), { flush: "post" });
watch([local, () => media.local], () => local.value && (local.value.srcObject = media.local), { flush: "post" });
</script>

<template>
	<div v-if="call.video && (call.status === 'connecting' || call.status === 'active')" class="call-video" :class="{ waiting: !media.remote }">
		<video ref="remote" class="call-remote" autoplay playsinline muted></video>
		<video ref="local" class="call-self" :class="{ off: call.cameraOff }" autoplay playsinline muted></video>
		<span v-if="!media.remote" class="call-wait">{{ $t("Waiting for {name}'s camera…", { name: call.peer }) }}</span>
	</div>
</template>

<style scoped>
/* The sound plays from the call's own audio element, so these videos are muted (no echo, no double sound). */
.call-video { position: fixed; z-index: 55; top: 52px; right: 8px; width: min(360px, calc(100vw - 16px)); aspect-ratio: 4 / 3; background: #000; border-radius: var(--radius); overflow: hidden; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45); }
.call-remote { width: 100%; height: 100%; object-fit: cover; }
.call-self { position: absolute; right: 6px; bottom: 6px; width: 28%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.5); transform: scaleX(-1); background: #222; }
.call-self.off { opacity: 0.25; }
.call-wait { position: absolute; inset: 0; display: grid; place-items: center; color: #ddd; font-size: 0.9em; text-align: center; padding: 1em; }
</style>
