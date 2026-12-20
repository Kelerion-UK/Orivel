<script setup>
import { computed, onMounted, ref } from "vue";
import { state, send, closeModal, joinChannel, isTouchDevice } from "../store.js";
import { indexChannels, filterChannels } from "../lib/channel-filter.js";
import Icon from "./Icon.vue";

const netId = ref(state.ui.modalArg?.netId || state.buffers[state.active]?.netId || Object.keys(state.networks)[0]);
const q = ref("");
const box = ref(null);
const loading = ref(false);
const list = computed(() => state.chanlist[netId.value] || null);
const index = computed(() => indexChannels(list.value));
const matches = computed(() => filterChannels(index.value, q.value));
const filtered = computed(() => matches.value.slice(0, 300));

function load() {
	loading.value = true;
	delete state.chanlist[netId.value];
	send({ t: "chanlist", netId: netId.value });
	setTimeout(() => (loading.value = false), 15000);
}
onMounted(() => {
	// The autofocus attribute only works once per page. Not on touch screens, where the keyboard would cover the list.
	if (!isTouchDevice()) box.value?.focus();
	if (!list.value && state.networks[netId.value]?.status === "connected") load();
});
/** Enter or the button joins exactly what was typed; clicking a row joins that one. */
function joinTyped() {
	const name = q.value.trim();
	if (name) join(name.startsWith("#") ? name : "#" + name);
}
function join(name) {
	joinChannel(netId.value, name);
	closeModal();
}
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal wide">
			<div class="modal-head">
				<Icon name="hash" />
				<h2>{{ $t("Join a channel") }}</h2>
				<select v-model="netId" class="select" style="width: auto" @change="!list && load()">
					<option v-for="n in state.networks" :key="n.id" :value="n.id">{{ n.name }}</option>
				</select>
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<form class="row" style="margin-bottom: 0.8em" @submit.prevent="joinTyped">
					<input ref="box" v-model="q" class="input grow" :placeholder="$t('Type to filter the list, or name a channel to join')" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" />
					<button class="btn primary" :disabled="!q.trim()">{{ $t("Join") }}</button>
				</form>
				<div class="row" style="margin-bottom: 0.6em">
					<div v-if="!list" class="muted grow">{{ loading ? $t("Fetching channel list from the server…") : $t("Load the server's channel list to browse.") }}</div>
					<div v-else class="muted hint grow">{{ filtered.length < list.length ? $t("{total} channels, showing {shown}", { total: list.length, shown: filtered.length }) : $tn(list.length, "{n} channel", "{n} channels") }}</div>
					<button class="btn sm" @click="load">{{ list ? $t("Refresh") : $t("Load list") }}</button>
				</div>
				<div v-for="c in filtered" :key="c.name" class="buf-item" style="align-items: flex-start" @click="join(c.name)">
					<Icon name="hash" :size="16" class="faint" style="margin-top: 3px" />
					<div class="grow" style="min-width: 0">
						<b>{{ c.name }}</b>
						<div class="faint" style="font-size: 0.84em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ c.topic }}</div>
					</div>
					<span class="chip">{{ c.users }}</span>
				</div>
			</div>
		</div>
	</div>
</template>
