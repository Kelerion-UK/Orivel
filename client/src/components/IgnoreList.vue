<script setup>
// Settings → Privacy: who you ignore on each network, with a way to add and to stop.
// Uses /ignore and /unignore, so it works the same as typing them (guests too).
import { computed, reactive } from "vue";
import { state, send } from "../store.js";

const nets = computed(() => Object.values(state.networks));
const entry = reactive({});
const list = (net) => net.config?.ignores || [];
const run = (net, text) => send({ t: "send", netId: net.id, bufId: null, text });
function add(net) {
	const who = String(entry[net.id] || "").trim().split(/\s+/)[0];
	if (who) run(net, "/ignore " + who);
	entry[net.id] = "";
}
</script>

<template>
	<h3 class="settings-h">{{ $t("Ignored people") }}</h3>
	<p class="hint" style="margin-top: 0">{{ $t("You don't see anything they send. A nick, or a mask like *!*@bad.host.") }}</p>
	<div v-for="net in nets" :key="net.id" class="ignore-net">
		<b v-if="nets.length > 1">{{ net.name }}</b>
		<div v-for="who in list(net)" :key="who" class="ignore-row">
			<code class="grow">{{ who }}</code>
			<button class="btn sm" @click="run(net, '/unignore ' + who)">{{ $t("Stop ignoring") }}</button>
		</div>
		<p v-if="!list(net).length" class="muted">{{ $t("Nobody.") }}</p>
		<form class="ignore-row" @submit.prevent="add(net)">
			<input v-model="entry[net.id]" class="input grow" :placeholder="$t('Nick or mask to ignore')" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" />
			<button class="btn sm">{{ $t("Ignore") }}</button>
		</form>
	</div>
</template>

<style scoped>
.ignore-net { margin-bottom: 0.8em; }
.ignore-row { display: flex; align-items: center; gap: 0.6em; padding: 0.25em 0; }
.ignore-row code { overflow-wrap: anywhere; }
</style>
