<script setup>
import { t, tn } from "../lib/i18n.js";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { state, request, closeModal, toast } from "../store.js";
import Icon from "./Icon.vue";

const arg = state.ui.modalArg || {};
const o = reactive({
	netId: arg.netId || "", // "" = all networks
	onlyQuiet: false,
	days: 30,
	keepPinned: true,
	keepUnread: true,
});
const count = ref(null);
const busy = ref(false);
const nets = computed(() => Object.values(state.networks));
const openCount = computed(() => Object.values(state.buffers).filter((b) => b.type === "query" && (!o.netId || b.netId === o.netId)).length);

const payload = () => ({
	t: "close-queries",
	netId: o.netId || undefined,
	olderThanDays: o.onlyQuiet ? Number(o.days) || 0 : 0,
	keepPinned: o.keepPinned,
	keepUnread: o.keepUnread,
});

let seq = 0;
async function preview() {
	const mine = ++seq;
	const r = await request({ ...payload(), dryRun: true });
	if (mine === seq) count.value = r?.count ?? null;
}
watch(o, preview, { deep: true });
onMounted(preview);

async function go() {
	busy.value = true;
	const r = await request(payload());
	busy.value = false;
	closeModal();
	toast(tn(r?.count ?? 0, "Closed {n} direct message — their history is kept", "Closed {n} direct messages — their history is kept"));
}
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<form class="modal" style="width: min(480px, 100%)" @submit.prevent="go">
			<div class="modal-head">
				<Icon name="x" />
				<h2>{{ $t("Close direct messages") }}</h2>
				<button type="button" class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<div class="field">
					<label>{{ $t("Network") }}</label>
					<select v-model="o.netId" class="select">
						<option value="">{{ $t("All networks") }}</option>
						<option v-for="n in nets" :key="n.id" :value="n.id">{{ n.name }}</option>
					</select>
				</div>
				<label class="setting-row" style="cursor: pointer">
					<div class="s-text">
						<b>{{ $t("Only ones with no messages in the last") }}</b>
						<span class="row" style="margin-top: 0.3em"><input v-model.number="o.days" type="number" min="1" class="input" style="width: 80px; padding: 0.25em 0.5em" :disabled="!o.onlyQuiet" @click.stop /> {{ $t("days") }}</span>
					</div>
					<input v-model="o.onlyQuiet" type="checkbox" class="switch" />
				</label>
				<label class="setting-row" style="cursor: pointer"><div class="s-text"><b>{{ $t("Keep pinned") }}</b></div><input v-model="o.keepPinned" type="checkbox" class="switch" /></label>
				<label class="setting-row" style="cursor: pointer"><div class="s-text"><b>{{ $t("Keep ones with unread messages") }}</b></div><input v-model="o.keepUnread" type="checkbox" class="switch" /></label>
				<p class="hint" style="margin-top: 1em">{{ $t("Closing only hides the conversation. Its history stays in Orivel, in search and in your text logs — message someone (or use Ctrl+K) to reopen it with everything still there.") }}</p>
			</div>
			<div class="modal-foot">
				<span class="muted" style="margin-right: auto; font-size: 0.9em">{{ count === null ? $t("Counting…") : $tn(openCount, "{count} of {n} open DM will close", "{count} of {n} open DMs will close", { count }) }}</span>
				<button type="button" class="btn" @click="closeModal">{{ $t("Cancel") }}</button>
				<button class="btn danger" :disabled="busy || !count">{{ count ? $t("Close {count}", { count }) : $t("Close") }}</button>
			</div>
		</form>
	</div>
</template>
