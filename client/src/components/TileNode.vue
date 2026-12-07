<script setup>
// Layout → Tiled: one node of the pane tree. A split shows its two halves with a draggable divider;
// a pane shows a conversation. Drag a conversation (from the sidebar, or a pane's header) onto a
// pane's edge to split it, or onto its middle to show it there.
import { computed, ref } from "vue";
import { state, focusBuffer, setActive, splitEmpty } from "../store.js";
import { layout, leaves, splitPane, placeInPane, closePane, setRatio, saveLayout } from "../lib/layout.js";
import ChatView from "./ChatView.vue";
import Icon from "./Icon.vue";

defineOptions({ name: "TileNode" });
const props = defineProps({ node: { type: Object, required: true } });
const BUF = "application/x-orivel-buffer";

const isLeaf = computed(() => "bufId" in props.node);
const buffer = computed(() => (isLeaf.value ? state.buffers[props.node.bufId] : null));
const many = computed(() => leaves(layout.tree).length > 1);

// ---- dropping a conversation on a pane ----
const zone = ref(null);
function zoneAt(e) {
	const r = e.currentTarget.getBoundingClientRect();
	const x = (e.clientX - r.left) / r.width;
	const y = (e.clientY - r.top) / r.height;
	const edges = [
		["left", x],
		["right", 1 - x],
		["top", y],
		["bottom", 1 - y],
	].sort((a, b) => a[1] - b[1]);
	return edges[0][1] < 0.25 ? edges[0][0] : "center";
}
function onOver(e) {
	if (![...(e.dataTransfer?.types || [])].includes(BUF)) return;
	e.preventDefault();
	e.dataTransfer.dropEffect = "move";
	zone.value = zoneAt(e);
}
function onLeave(e) {
	if (!e.currentTarget.contains(e.relatedTarget)) zone.value = null;
}
function onDrop(e) {
	const z = zone.value;
	zone.value = null;
	const id = e.dataTransfer.getData(BUF);
	if (!id || !state.buffers[id]) return;
	e.preventDefault();
	e.stopPropagation();
	if (z === "center") placeInPane(props.node.id, id);
	else splitPane(props.node.id, z, id);
	setActive(id);
}

function onPaneDown() {
	if (buffer.value) focusBuffer(props.node.bufId);
	else layout.focus = props.node.id; // an empty pane: the next conversation you pick goes here
}

function close() {
	closePane(props.node.id);
	const f = leaves(layout.tree).find((l) => l.id === layout.focus);
	if (f) setActive(f.bufId);
}

// ---- resizing a split ----
const splitEl = ref(null);
function startResize(e) {
	e.preventDefault();
	const el = splitEl.value;
	const row = props.node.dir === "row";
	const move = (ev) => {
		const r = el.getBoundingClientRect();
		setRatio(props.node.id, row ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
	};
	const up = () => {
		removeEventListener("pointermove", move);
		removeEventListener("pointerup", up);
		document.body.classList.remove("resizing-" + props.node.dir);
		saveLayout();
	};
	document.body.classList.add("resizing-" + props.node.dir);
	addEventListener("pointermove", move);
	addEventListener("pointerup", up);
}
</script>

<template>
	<div v-if="!isLeaf" ref="splitEl" class="tile-split" :class="'split-' + node.dir">
		<div class="tile-cell" :style="{ flex: `${node.ratio} 1 0px` }"><TileNode :node="node.a" /></div>
		<div class="tile-divider" :title="$t('Drag to resize')" @pointerdown="startResize"></div>
		<div class="tile-cell" :style="{ flex: `${1 - node.ratio} 1 0px` }"><TileNode :node="node.b" /></div>
	</div>
	<div v-else class="tile-pane" :class="{ current: many && state.active === node.bufId }" @pointerdown.capture="onPaneDown" @dragover="onOver" @dragleave="onLeave" @drop="onDrop">
		<ChatView v-if="buffer" :key="buffer.id" :buffer="buffer" frame="tile">
			<template #frame>
				<button class="icon-btn" :title="$t('Split: a new pane on the right')" @click.stop="splitEmpty(node.id, 'right')"><Icon name="columns" /></button>
				<button class="icon-btn" :title="$t('Split: a new pane below')" @click.stop="splitEmpty(node.id, 'bottom')"><Icon name="rows" /></button>
				<button v-if="many" class="icon-btn" :title="$t('Close this pane (the conversation stays open)')" @click.stop="close"><Icon name="x" /></button>
			</template>
		</ChatView>
		<div v-else class="tile-empty" :class="{ current: layout.focus === node.id }">
			<div>
				<b>{{ $t("Empty pane") }}</b>
				<p class="muted">{{ $t("Click a channel or DM in the sidebar to show it here, or drag one in.") }}</p>
			</div>
			<button v-if="many" class="icon-btn tile-empty-x" :title="$t('Close this pane')" @click.stop="close"><Icon name="x" /></button>
		</div>
		<div v-if="zone" class="tile-drop" :class="zone"></div>
	</div>
</template>
