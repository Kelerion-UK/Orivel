<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { state, send, closeModal, openModal } from "../store.js";
import Icon from "./Icon.vue";

const netId = state.ui.modalArg?.netId;
const net = computed(() => state.networks[netId]);
const tab = ref("caps");
const logEl = ref(null);
const raw = computed(() => state.raw[netId] || []);
const filter = ref("");
const line = ref("");
const serverBuf = computed(() => Object.values(state.buffers).find((b) => b.netId === netId && b.type === "server"));

const FEATURE_LABELS = {
	avatars: /* i18n */ "Avatars & profiles (metadata)",
	typing: /* i18n */ "Typing indicators",
	reactions: /* i18n */ "Reactions",
	replies: /* i18n */ "Replies",
	redaction: /* i18n */ "Message deletion",
	readMarker: /* i18n */ "Read-marker sync",
	chathistory: /* i18n */ "Server history",
	multiline: /* i18n */ "Multi-line messages",
	monitor: /* i18n */ "Online tracking (MONITOR)",
	registration: /* i18n */ "Account registration",
};

const offeredOnly = computed(() => Object.keys(net.value?.availableCaps || {}).filter((c) => !(net.value?.caps || []).includes(c)));
const shown = computed(() => {
	const f = filter.value.toLowerCase();
	return raw.value.filter((r) => !f || r.line.toLowerCase().includes(f)).slice(-800);
});

onMounted(() => send({ t: "raw-subscribe", netId, on: true }));
onBeforeUnmount(() => send({ t: "raw-subscribe", netId, on: false }));
watch(
	() => shown.value.length,
	async () => {
		await nextTick();
		if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight;
	},
);
function sendRaw() {
	if (!line.value.trim() || !serverBuf.value) return;
	send({ t: "send", netId, bufId: serverBuf.value.id, text: "/raw " + line.value });
	line.value = "";
}
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal wide" style="height: min(86vh, 820px)">
			<div class="modal-head">
				<Icon name="terminal" />
				<h2>{{ net?.name }} — {{ net?.status }}</h2>
				<div class="seg">
					<button :class="{ on: tab === 'caps' }" @click="tab = 'caps'">{{ $t("Capabilities") }}</button>
					<button v-if="!state.guest" :class="{ on: tab === 'isupport' }" @click="tab = 'isupport'">{{ $t("ISUPPORT") }}</button>
					<button :class="{ on: tab === 'raw' }" @click="tab = 'raw'">{{ $t("Raw log") }}</button>
				</div>
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<template v-if="tab === 'caps'">
					<h3 class="settings-h">{{ $t("Features on this network") }}</h3>
					<div class="cap-grid" style="margin-bottom: 1em">
						<span v-for="(label, key) in FEATURE_LABELS" :key="key" class="chip" :class="{ accent: net?.features?.[key] }">{{ net?.features?.[key] ? "✓" : "✕" }} {{ $t(label) }}</span>
					</div>
					<p v-if="net?.metadataCap" class="hint">{{ $t("Metadata via") }} <code>{{ net.metadataCap }}</code>. {{ net.account ? $t("You're logged in as {account}.", { account: net.account }) : $t("You're not logged in.") }}</p>
					<h3 class="settings-h">{{ $t("Enabled ({n})", { n: net?.caps?.length || 0 }) }}</h3>
					<div class="cap-grid"><span v-for="c in net?.caps" :key="c" class="chip accent" :title="net.availableCaps[c] || ''">{{ c }}</span></div>
					<template v-if="offeredOnly.length">
						<h3 class="settings-h">{{ $t("Offered but not requested") }}</h3>
						<div class="cap-grid"><span v-for="c in offeredOnly" :key="c" class="chip" :title="net.availableCaps[c] || ''">{{ c }}</span></div>
					</template>
					<div style="margin-top: 1.2em">
						<button v-if="!state.guest" class="btn sm" @click="openModal('network', { netId })"><Icon name="settings" :size="14" /> {{ $t("Edit network") }}</button>
					</div>
				</template>
				<template v-else-if="tab === 'isupport' && !state.guest">
					<table style="width: 100%; font-size: 0.85em; border-collapse: collapse">
						<tr v-for="(v, k) in net?.isupport" :key="k" style="border-bottom: 1px solid var(--border)">
							<td style="padding: 0.3em 0.6em; font-weight: 700; font-family: var(--font-mono)">{{ k }}</td>
							<td style="padding: 0.3em 0.6em; font-family: var(--font-mono); word-break: break-all">{{ v }}</td>
						</tr>
					</table>
				</template>
				<template v-else>
					<div class="row" style="margin-bottom: 0.5em">
						<input v-model="filter" class="input grow" :placeholder="$t('Filter lines…')" />
						<button class="btn sm" @click="state.raw[netId] = []">{{ $t("Clear") }}</button>
					</div>
					<div ref="logEl" class="raw-log">
						<div v-if="!shown.length" class="faint">{{ $t("Live traffic appears here while this window is open. Passwords are masked.") }}</div>
						<div v-for="(r, i) in shown" :key="i" :class="r.dir">{{ r.dir === "in" ? "«" : "»" }} {{ r.line }}</div>
					</div>
					<form class="row" style="margin-top: 0.5em" @submit.prevent="sendRaw">
						<input v-model="line" class="input grow" style="font-family: var(--font-mono)" :placeholder="$t('RAW COMMAND (e.g. CAP LIST)')" />
						<button class="btn">{{ $t("Send") }}</button>
					</form>
				</template>
			</div>
		</div>
	</div>
</template>
