<script setup>
import { computed, onMounted, ref } from "vue";
import { state, send, closeModal, joinChannel } from "../store.js";
import { fold, stripFormatting } from "../lib/format.js";
import Icon from "./Icon.vue";

const netId = ref(state.ui.modalArg?.netId || state.buffers[state.active]?.netId || Object.keys(state.networks)[0]);
const q = ref("");
const direct = ref("");
const loading = ref(false);
const list = computed(() => state.chanlist[netId.value] || null);
const filtered = computed(() => {
	const f = fold(q.value);
	return (list.value || []).filter((c) => !f || fold(c.name).includes(f) || fold(c.topic).includes(f)).slice(0, 300);
});

function load() {
	loading.value = true;
	delete state.chanlist[netId.value];
	send({ t: "chanlist", netId: netId.value });
	setTimeout(() => (loading.value = false), 15000);
}
onMounted(() => {
	if (!list.value && state.networks[netId.value]?.status === "connected") load();
});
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
				<form class="row" style="margin-bottom: 1em" @submit.prevent="direct && join(direct.startsWith('#') ? direct : '#' + direct)">
					<input v-model="direct" class="input grow" :placeholder="$t('#channel')" autofocus />
					<button class="btn primary">{{ $t("Join") }}</button>
				</form>
				<div class="row" style="margin-bottom: 0.6em">
					<input v-model="q" class="input grow" :placeholder="$t('Filter the channel list…')" />
					<button class="btn" @click="load">{{ list ? $t("Refresh") : $t("Load list") }}</button>
				</div>
				<div v-if="!list" class="muted">{{ loading ? $t("Fetching channel list from the server…") : $t("Load the server's channel list to browse.") }}</div>
				<div v-else class="muted hint" style="margin-bottom: 0.4em">{{ filtered.length < list.length ? $t("{total} channels, showing {shown}", { total: list.length, shown: filtered.length }) : $tn(list.length, "{n} channel", "{n} channels") }}</div>
				<div v-for="c in filtered" :key="c.name" class="buf-item" style="align-items: flex-start" @click="join(c.name)">
					<Icon name="hash" :size="16" class="faint" style="margin-top: 3px" />
					<div class="grow" style="min-width: 0">
						<b>{{ c.name }}</b>
						<div class="faint" style="font-size: 0.84em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ stripFormatting(c.topic) }}</div>
					</div>
					<span class="chip">{{ c.users }}</span>
				</div>
			</div>
		</div>
	</div>
</template>
