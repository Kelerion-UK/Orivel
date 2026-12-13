<script setup>
import { state, setActive } from "../store.js";

function open(p) {
	const i = state.ui.popups.indexOf(p);
	if (i !== -1) state.ui.popups.splice(i, 1);
	if (p.bufId) setActive(p.bufId);
}
function dismiss(p) {
	const i = state.ui.popups.indexOf(p);
	if (i !== -1) state.ui.popups.splice(i, 1);
}
</script>

<template>
	<div v-if="state.ui.popups.length" class="popups" role="status" aria-live="polite">
		<div v-for="p in state.ui.popups" :key="p.id" class="popup" @click="open(p)" @contextmenu.prevent="dismiss(p)">
			<img v-if="p.avatar" class="popup-av" :src="p.avatar" alt="" />
			<div class="popup-body">
				<b class="popup-title">{{ p.title }}</b>
				<span class="popup-reason">{{ $t(p.reason) }}</span>
				<span class="popup-text">{{ p.text }}</span>
			</div>
		</div>
	</div>
</template>
