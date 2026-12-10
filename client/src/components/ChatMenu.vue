<script setup>
// The right-click menu of a conversation (opened with openChatMenu in store.js).
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { state } from "../store.js";
import ChatMenuItems from "./ChatMenuItems.vue";

const m = computed(() => state.ui.chatMenu);
const buffer = computed(() => state.buffers[m.value.bufId]);
const el = ref(null);
const pos = ref({ left: m.value.x, top: m.value.y });

function close() {
	state.ui.chatMenu = null;
}
function outside(e) {
	if (el.value && !el.value.contains(e.target)) close();
}
function key(e) {
	if (e.key === "Escape") close();
}
function place() {
	if (!el.value) return;
	const w = el.value.offsetWidth;
	const h = el.value.offsetHeight;
	pos.value = { left: Math.max(6, Math.min(m.value.x, innerWidth - w - 6)), top: Math.max(6, Math.min(m.value.y, innerHeight - h - 6)) };
}
let ro = null;
let timer = null;
onMounted(async () => {
	await nextTick();
	place();
	ro = new ResizeObserver(place); // the confirm label is wider
	if (el.value) ro.observe(el.value);
	timer = setTimeout(() => window.addEventListener("pointerdown", outside, true), 0);
	window.addEventListener("keydown", key);
});
onBeforeUnmount(() => {
	clearTimeout(timer);
	window.removeEventListener("pointerdown", outside, true);
	window.removeEventListener("keydown", key);
	ro?.disconnect();
});
</script>

<template>
	<Teleport to="body">
		<div v-if="buffer" ref="el" class="popover menu" :style="{ left: pos.left + 'px', top: pos.top + 'px' }" @contextmenu.prevent>
			<ChatMenuItems :buffer="buffer" @done="close" />
		</div>
	</Teleport>
</template>
