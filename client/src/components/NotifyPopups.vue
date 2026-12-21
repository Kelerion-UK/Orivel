<script setup>
import { state, setActive, joinChannel, openQuery } from "../store.js";

function open(p) {
	if (p.invite) return; // answered with its buttons
	const i = state.ui.popups.indexOf(p);
	if (i !== -1) state.ui.popups.splice(i, 1);
	if (p.bufId) setActive(p.bufId);
	else if (p.dm) openQuery(p.dm.netId, p.dm.nick);
}
function join(p) {
	dismiss(p);
	joinChannel(p.invite.netId, p.invite.channel);
}
function dismiss(p) {
	const i = state.ui.popups.indexOf(p);
	if (i !== -1) state.ui.popups.splice(i, 1);
}
</script>

<template>
	<div v-if="state.ui.popups.length" class="popups" role="status" aria-live="polite">
		<div v-for="p in state.ui.popups" :key="p.id" class="popup" @click="open(p)" @contextmenu.prevent="dismiss(p)">
			<img v-if="p.avatar" class="popup-av" :src="p.avatar" alt="" @error="p.avatar = null" />
			<div class="popup-body">
				<b class="popup-title">{{ p.title }}</b>
				<span class="popup-reason">{{ $t(p.reason) }}</span>
				<span v-if="p.text" class="popup-text">{{ p.text }}</span>
				<span v-if="p.invite" class="row" style="gap: 0.4em; margin-top: 0.4em; justify-content: flex-end">
					<button class="btn sm ghost" @click.stop="dismiss(p)">{{ $t("Not now") }}</button>
					<button class="btn sm primary" @click.stop="join(p)">{{ $t("Join channel") }}</button>
				</span>
			</div>
		</div>
	</div>
</template>
