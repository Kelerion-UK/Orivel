<script setup>
// Layout → Floating: each conversation in a window you can move (by its header), resize (corner),
// minimise, maximise and close. The bar along the bottom lists them all, with unread counts.
// Open one from the sidebar, or drag it from the sidebar onto the empty space.
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { state, focusBuffer, setActive } from "../store.js";
import { layout, openWindow, raiseWindow, closeWindow, clampWindow, topWindow, saveLayout, MIN_SIZE } from "../lib/layout.js";
import ChatView from "./ChatView.vue";
import Icon from "./Icon.vue";

const BUF = "application/x-orivel-buffer";
const desk = ref(null);
const area = ref({ width: 0, height: 0 });
const wins = computed(() => layout.wins.filter((w) => state.buffers[w.bufId]));
const shown = computed(() => wins.value.filter((w) => !w.min));

function measure() {
	const r = desk.value?.getBoundingClientRect();
	if (!r) return;
	area.value = { width: r.width, height: r.height - 34 }; // the window bar
	for (const w of layout.wins) clampWindow(w, area.value);
}
let ro;
onMounted(() => {
	measure();
	ro = new ResizeObserver(measure);
	ro.observe(desk.value);
});
onBeforeUnmount(() => ro?.disconnect());

function styleOf(w) {
	if (w.max) return { left: 0, top: 0, width: "100%", height: `${area.value.height}px`, zIndex: w.z };
	return { left: w.x + "px", top: w.y + "px", width: w.w + "px", height: w.h + "px", zIndex: w.z };
}

/** After closing or minimising the current window, the next one up becomes current. */
function nextCurrent() {
	const top = topWindow();
	if (top) setActive(top.bufId);
}
function minimise(w) {
	w.min = true;
	saveLayout();
	if (state.active === w.bufId) nextCurrent();
}
function toggleMax(w) {
	w.max = !w.max;
	saveLayout();
}
function close(w) {
	closeWindow(w.bufId);
	if (state.active === w.bufId) nextCurrent();
}
function fromBar(w) {
	if (!w.min && state.active === w.bufId) return minimise(w);
	w.min = false;
	raiseWindow(w);
	saveLayout();
	setActive(w.bufId);
}

// ---- moving and resizing (pointer events, so it works with a mouse, pen or touch) ----
function drag(e, w, apply) {
	e.preventDefault();
	const start = { x: e.clientX, y: e.clientY, wx: w.x, wy: w.y, ww: w.w, wh: w.h };
	const move = (ev) => {
		apply(start, ev.clientX - start.x, ev.clientY - start.y);
		clampWindow(w, area.value);
	};
	const up = () => {
		removeEventListener("pointermove", move);
		removeEventListener("pointerup", up);
		document.body.classList.remove("dragging-window");
		saveLayout();
	};
	document.body.classList.add("dragging-window");
	addEventListener("pointermove", move);
	addEventListener("pointerup", up);
}
function startMove(e, w) {
	if (w.max) return;
	drag(e, w, (s, dx, dy) => {
		w.x = s.wx + dx;
		w.y = s.wy + dy;
	});
}
function startResize(e, w) {
	if (w.max) return;
	drag(e, w, (s, dx, dy) => {
		w.w = Math.max(MIN_SIZE.w, s.ww + dx);
		w.h = Math.max(MIN_SIZE.h, s.wh + dy);
	});
}

// ---- dropping a conversation from the sidebar ----
function onOver(e) {
	if (![...(e.dataTransfer?.types || [])].includes(BUF)) return;
	e.preventDefault();
	e.dataTransfer.dropEffect = "move";
}
function onDrop(e) {
	const id = e.dataTransfer.getData(BUF);
	if (!id || !state.buffers[id]) return;
	e.preventDefault();
	const r = desk.value.getBoundingClientRect();
	const w = layout.wins.find((x) => x.bufId === id);
	if (w) {
		w.x = e.clientX - r.left - 40;
		w.y = e.clientY - r.top - 16;
		w.min = false;
		clampWindow(w, area.value);
		raiseWindow(w);
		saveLayout();
	} else openWindow(id, area.value, { x: e.clientX - r.left, y: e.clientY - r.top });
	setActive(id);
}

const label = (b) => (b.type === "server" ? state.networks[b.netId]?.name || "Server" : b.name);
</script>

<template>
	<div ref="desk" class="float-desk" @dragover="onOver" @drop="onDrop">
		<div v-for="w in wins" v-show="!w.min" :key="w.bufId" class="fwin" :class="{ current: state.active === w.bufId, max: w.max }" :style="styleOf(w)" @pointerdown.capture="focusBuffer(w.bufId)">
			<ChatView :buffer="state.buffers[w.bufId]" frame="float" @head-pointerdown="startMove($event, w)">
				<template #frame>
					<button class="icon-btn" :title="$t('Minimise')" @click.stop="minimise(w)"><Icon name="minus" /></button>
					<button class="icon-btn" :title="w.max ? $t('Restore') : $t('Maximise')" @click.stop="toggleMax(w)"><Icon :name="w.max ? 'layers' : 'square'" /></button>
					<button class="icon-btn" :title="$t('Close this window (the conversation stays open)')" @click.stop="close(w)"><Icon name="x" /></button>
				</template>
			</ChatView>
			<div v-if="!w.max" class="fwin-resize" :title="$t('Drag to resize')" @pointerdown.stop="startResize($event, w)"></div>
		</div>
		<div v-if="!shown.length" class="float-empty muted">{{ $t("Open a conversation from the sidebar, or drag one here.") }}</div>
		<div class="win-bar">
			<button v-for="w in wins" :key="w.bufId" class="win-chip" :class="{ current: state.active === w.bufId && !w.min, min: w.min }" :title="w.min ? $t('Show') : state.active === w.bufId ? $t('Minimise') : $t('Bring to front')" @click="fromBar(w)">
				<span class="win-name">{{ label(state.buffers[w.bufId]) }}</span>
				<span v-if="state.buffers[w.bufId].highlights || state.buffers[w.bufId].unread" class="count" :class="{ hl: state.buffers[w.bufId].highlights }">{{ state.buffers[w.bufId].highlights || state.buffers[w.bufId].unread }}</span>
			</button>
		</div>
	</div>
</template>
