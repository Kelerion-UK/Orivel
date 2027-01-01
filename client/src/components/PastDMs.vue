<script setup>
// Everyone you've had direct messages with, open or closed, with dates: click one to open it with its history.
import { computed, onMounted, ref, watch } from "vue";
import { state, request, closeModal, openQuery } from "../store.js";
import { fold } from "../lib/format.js";
import { i18n } from "../lib/i18n.js";
import { pickDMs } from "../lib/past-dms.js";
import { useDialogFocus } from "../lib/dialog-focus.js";
import Icon from "./Icon.vue";

const netId = ref(state.ui.modalArg?.netId || ""); // "" = all networks
const rows = ref(null);
const failed = ref(false);
const q = ref("");
const by = ref("last");
const desc = ref(true);
const box = ref(null);
useDialogFocus(box);

onMounted(async () => {
	const r = await request({ t: "past-dms" }, 60_000);
	failed.value = !r?.list;
	rows.value = r?.list || [];
});
const many = computed(() => Object.keys(state.networks).length > 1);
const inNet = computed(() => (rows.value || []).filter((r) => state.networks[r.netId] && (!netId.value || r.netId === netId.value)));
const found = computed(() => pickDMs(inNet.value, { q: q.value, by: by.value, desc: desc.value }));
const open = computed(() => new Set(Object.values(state.buffers).filter((b) => b.type === "query").map((b) => b.netId + "/" + fold(b.name))));

// Drawn a screenful or so at a time: some people have thousands
const shown = ref(150);
const body = ref(null);
watch([q, by, desc, netId], () => {
	shown.value = 150;
	if (body.value) body.value.scrollTop = 0;
});
function onScroll(e) {
	const el = e.target;
	if (el.scrollTop + el.clientHeight > el.scrollHeight - 600 && shown.value < found.value.length) shown.value += 150;
}
function sortBy(col) {
	if (by.value === col) desc.value = !desc.value;
	else {
		by.value = col;
		desc.value = col !== "name";
	}
}
const COLS = [
	{ id: "name", label: /* i18n */ "Nick" },
	{ id: "last", label: /* i18n */ "Last message" },
	{ id: "first", label: /* i18n */ "First message" },
	{ id: "count", label: /* i18n */ "Messages" },
];
const day = (time) => new Date(time).toLocaleDateString(i18n.lang, { day: "numeric", month: "short", year: "numeric" });
const full = (time) => new Date(time).toLocaleString(i18n.lang, { dateStyle: "medium", timeStyle: "short", hour12: state.prefs.timeFormat === "12" });
const number = (r) => r.count.toLocaleString(i18n.lang) + (r.more ? "+" : "");
function go(r) {
	if (!r) return;
	closeModal();
	openQuery(r.netId, r.name);
}
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal wide">
			<div class="modal-head">
				<Icon name="clock" />
				<h2>{{ $t("Past direct messages") }}</h2>
				<select v-if="many" v-model="netId" class="select" style="width: auto; max-width: 40%" :aria-label="$t('Network')">
					<option value="">{{ $t("All networks") }}</option>
					<option v-for="n in state.networks" :key="n.id" :value="n.id">{{ n.name }}</option>
				</select>
				<button class="icon-btn" :title="$t('Close')" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="past-tools">
				<input ref="box" v-model="q" class="input" :placeholder="$t('Filter by nick')" :aria-label="$t('Filter by nick')" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" @keydown.enter.prevent="go(found[0])" />
				<div v-if="rows" class="muted hint">{{ $tn(found.length, "{n} conversation", "{n} conversations") }}</div>
			</div>
			<div ref="body" class="modal-body" style="padding-top: 0" @scroll.passive="onScroll">
				<div v-if="!rows" class="muted" style="padding: 1em 0">{{ $t("Loading…") }}</div>
				<div v-else-if="failed" class="muted" style="padding: 1em 0">{{ $t("Couldn't load the list. Close this window and try again.") }}</div>
				<div v-else-if="!found.length" class="muted" style="padding: 1em 0">{{ $t("No results.") }}</div>
				<table v-else class="past-dms">
					<thead>
						<tr>
							<th v-for="c in COLS" :key="c.id" :class="'c-' + c.id" :aria-sort="by === c.id ? (desc ? 'descending' : 'ascending') : 'none'">
								<button @click="sortBy(c.id)">{{ $t(c.label) }}<span aria-hidden="true">{{ by === c.id ? (desc ? " ↓" : " ↑") : "" }}</span></button>
							</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="r in found.slice(0, shown)" :key="r.netId + '/' + r.name" @click="go(r)">
							<td class="c-name">
								<button class="past-nick">{{ r.name }}</button>
								<span v-if="open.has(r.netId + '/' + fold(r.name))" class="chip" style="margin-left: 0.5em">{{ $t("open") }}</span>
								<div v-if="many && !netId" class="faint past-net">{{ state.networks[r.netId]?.name }}</div>
							</td>
							<td class="c-last">{{ full(r.last) }}</td>
							<td class="c-first" :title="full(r.first)">{{ day(r.first) }}</td>
							<td class="c-count">{{ number(r) }}</td>
						</tr>
					</tbody>
				</table>
			</div>
		</div>
	</div>
</template>

<style scoped>
.past-tools { padding: 0.8em 1.2em; border-bottom: 1px solid var(--border); display: grid; gap: 0.4em; }
.past-dms { width: 100%; border-collapse: collapse; }
.past-dms th { position: sticky; top: 0; background: var(--bg-elevated); text-align: left; padding: 0.6em 0.5em; z-index: 1; }
.past-dms th button, .past-nick { font: inherit; font-weight: 700; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: inherit; }
.past-dms td { padding: 0.45em 0.5em; border-top: 1px solid var(--border); font-variant-numeric: tabular-nums; }
.past-dms tbody tr { cursor: pointer; }
.past-dms tbody tr:hover { background: var(--bg-hover); }
.past-dms .c-name { overflow-wrap: anywhere; }
.past-dms .c-count { text-align: right; }
.past-net { font-size: 0.8em; }
@media (max-width: 600px) {
	.past-dms .c-first { display: none; }
}
</style>
