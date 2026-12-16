<script setup>
// Clicking a #channel in a message asks first, so channels aren't joined by accident.
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { state, joinChannel, send } from "../store.js";
import Icon from "./Icon.vue";

const p = computed(() => state.ui.chanPrompt);
const net = computed(() => state.networks[p.value?.netId]);
const el = ref(null);
const pos = ref({ left: "0px", top: "0px" });

function close() {
	state.ui.chanPrompt = null;
}
function join() {
	joinChannel(p.value.netId, p.value.name);
	close();
}
// Add-on options for this channel (lib/addons.js): the command is typed in the current conversation, or on the
// network's server tab when you're looking at another network.
function run(item) {
	const text = item.template.replaceAll("{channel}", p.value.name);
	const cur = state.buffers[state.active];
	const buf = cur?.netId === p.value.netId ? cur : Object.values(state.buffers).find((b) => b.netId === p.value.netId && b.type === "server");
	if (buf) send({ t: "send", netId: buf.netId, bufId: buf.id, text });
	close();
}
function onOutside(e) {
	if (e.type === "keydown") {
		if (e.key === "Escape") close();
	} else if (!el.value?.contains(e.target)) close();
}
onMounted(async () => {
	await nextTick();
	const r = el.value.getBoundingClientRect();
	pos.value = {
		left: Math.max(8, Math.min(p.value.x - 20, innerWidth - r.width - 8)) + "px",
		top: (p.value.y + 14 + r.height > innerHeight - 8 ? p.value.y - r.height - 10 : p.value.y + 14) + "px",
	};
	setTimeout(() => {
		document.addEventListener("mousedown", onOutside, true);
		document.addEventListener("keydown", onOutside, true);
	});
});
onUnmounted(() => {
	document.removeEventListener("mousedown", onOutside, true);
	document.removeEventListener("keydown", onOutside, true);
});
</script>

<template>
	<div ref="el" class="popover chan-prompt" :style="pos" @click.stop>
		<div class="row" style="gap: 0.5em; align-items: center">
			<Icon name="hash" :size="16" />
			<b class="grow" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ p.name }}</b>
		</div>
		<div v-if="net && net.status !== 'connected'" class="hint" style="margin-top: 0.3em">{{ $t("{network} isn't connected", { network: net.name }) }}</div>
		<div v-else-if="Object.keys(state.networks).length > 1 && net" class="hint" style="margin-top: 0.3em">on {{ net.name }}</div>
		<!-- Add-on options sit between Cancel and Join, as buttons like them -->
		<div class="row" style="gap: 0.4em; margin-top: 0.6em; justify-content: flex-end; flex-wrap: wrap">
			<button class="btn sm ghost" @click="close">{{ $t("Cancel") }}</button>
			<button v-for="it in p.extra?.items || []" :key="it.id" class="btn sm" :disabled="net && net.status !== 'connected'" @click="run(it)">{{ it.label }}</button>
			<button class="btn sm primary" :disabled="net && net.status !== 'connected'" @click="join">{{ $t("Join channel") }}</button>
		</div>
	</div>
</template>
