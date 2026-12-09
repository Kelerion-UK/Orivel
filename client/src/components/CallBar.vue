<script setup>
import { computed, onBeforeUnmount, ref } from "vue";
import { call, acceptCall, declineCall, endCall, toggleMute, toggleCamera } from "../lib/calls.js";
import Icon from "./Icon.vue";

// A strip across the top while a voice call is ringing or going on. Only one call at a time.
const now = ref(Date.now());
const tick = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(tick));
const clock = computed(() => {
	const s = Math.max(0, Math.floor((now.value - call.startedAt) / 1000));
	return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
});
</script>

<template>
	<div v-if="call.status !== 'idle'" class="call-bar" :class="call.status" role="status" aria-live="polite">
		<Icon :name="call.video || call.offeredVideo ? 'video' : 'phone'" :size="18" />
		<span class="call-text">
			<template v-if="call.status === 'ringing'">{{ call.offeredVideo ? $t("{name} is video calling…", { name: call.peer }) : $t("{name} is calling…", { name: call.peer }) }}</template>
			<template v-else-if="call.status === 'calling'">{{ $t("Calling {name}…", { name: call.peer }) }}</template>
			<template v-else-if="call.status === 'connecting'">{{ $t("Connecting to {name}…", { name: call.peer }) }}</template>
			<template v-else>{{ $t("On a call with {name}", { name: call.peer }) }} · <span class="call-clock">{{ clock }}</span></template>
		</span>
		<template v-if="call.status === 'ringing'">
			<button class="btn sm call-accept" @click="acceptCall(true)">{{ call.offeredVideo ? $t("Answer with video") : $t("Answer") }}</button>
			<button v-if="call.offeredVideo" class="btn sm" @click="acceptCall(false)">{{ $t("Audio only") }}</button>
			<button class="btn sm call-end" @click="declineCall">{{ $t("Decline") }}</button>
		</template>
		<template v-else>
			<button v-if="call.status === 'active' && call.video" class="btn sm" :class="{ primary: call.cameraOff }" :title="call.cameraOff ? $t('Camera on') : $t('Camera off')" @click="toggleCamera"><Icon :name="call.cameraOff ? 'video-off' : 'video'" :size="16" /></button>
			<button v-if="call.status === 'active'" class="btn sm" :class="{ primary: call.muted }" :title="call.muted ? $t('Unmute') : $t('Mute')" @click="toggleMute"><Icon :name="call.muted ? 'mic-off' : 'mic'" :size="16" /> {{ call.muted ? $t("Unmute") : $t("Mute") }}</button>
			<button class="btn sm call-end" @click="endCall()"><Icon name="phone-off" :size="16" /> {{ call.status === "active" ? $t("Hang up") : $t("Cancel") }}</button>
		</template>
	</div>
</template>

<style scoped>
.call-bar { box-sizing: border-box; height: 44px; z-index: 60; display: flex; align-items: center; gap: 0.7em; padding: 0 0.9em; background: var(--accent); color: var(--accent-text); }
.call-bar.ringing { animation: call-pulse 1.4s ease-in-out infinite; }
.call-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.call-clock { font-variant-numeric: tabular-nums; }
.call-accept { background: #1f9d55; color: #fff; border-color: transparent; }
.call-end { background: #d64545; color: #fff; border-color: transparent; }
@keyframes call-pulse { 50% { filter: brightness(1.2); } }
@media (prefers-reduced-motion: reduce) { .call-bar.ringing { animation: none; } }
</style>
