<script setup>
// A channel's topic, modes and ban lists. Changes are the ordinary IRC commands (TOPIC, MODE), so the
// server decides what you're allowed to do and its answer shows in the channel.
import { computed, onMounted, ref, watch } from "vue";
import { t } from "../lib/i18n.js";
import { state, send, request, closeModal } from "../store.js";
import { buildContext } from "../lib/menuContext.js";
import { stripFormatting } from "../lib/format.js";
import Icon from "./Icon.vue";

const bufId = state.ui.modalArg?.bufId;
const buf = computed(() => state.buffers[bufId]);
const net = computed(() => state.networks[buf.value?.netId]);
const canEdit = computed(() => {
	const c = net.value && buildContext(buf.value.netId, net.value.nick, bufId);
	return !!c && (c.amChanop || c.amOper);
});

const info = ref(null);
const error = ref("");
const topic = ref(buf.value?.topic || "");
const key = ref("");
const limit = ref("");
const mask = ref({});

const LISTS = { b: /* i18n */ "Bans (and quiets)", e: /* i18n */ "Ban exceptions", I: /* i18n */ "Invite exceptions" };
const FLAGS = { m: /* i18n */ "Only voiced users and operators can speak", i: /* i18n */ "Invite only", t: /* i18n */ "Only operators can change the topic", n: /* i18n */ "No messages from outside the channel", s: /* i18n */ "Secret (hidden from lists)", p: /* i18n */ "Private" };

// "+ntkl secret 50" -> the letters that are set, and the arguments for k and l in order
const modes = computed(() => {
	const [letters = "", ...args] = String(buf.value?.modes || "").split(" ");
	const set = new Set(letters.replace(/[+-]/g, ""));
	const values = {};
	for (const c of letters) if (c === "k" || c === "l") values[c] = args.shift();
	return { set, values };
});
watch(modes, (m) => (limit.value = m.values.l || ""), { immediate: true });
watch(
	() => buf.value?.topic,
	(v) => (topic.value = v || ""),
);

const run = (line) => send({ t: "send", netId: buf.value.netId, bufId, text: line });
const word = (v) => String(v || "").trim().split(/\s+/)[0];

async function load() {
	error.value = "";
	const r = await request({ t: "channel-info", netId: buf.value.netId, bufId }, 40_000);
	if (r?.ok) info.value = r;
	else error.value = r?.error || t("No answer from the server");
}
const later = () => setTimeout(load, 1200); // after the server has applied it

const saveTopic = () => run(`/raw TOPIC ${buf.value.name} :${topic.value.replace(/[\r\n]+/g, " ")}`);
const setFlag = (f, on) => run(`/mode ${buf.value.name} ${on ? "+" : "-"}${f}`);
function setKey() {
	if (word(key.value)) run(`/mode ${buf.value.name} +k ${word(key.value)}`);
	key.value = "";
}
const clearKey = () => run(`/mode ${buf.value.name} -k ${modes.value.values.k || "*"}`);
function setLimit() {
	const n = parseInt(limit.value, 10);
	run(`/mode ${buf.value.name} ${n > 0 ? "+l " + n : "-l"}`);
}
function change(list, sign, value) {
	if (!word(value)) return;
	run(`/mode ${buf.value.name} ${sign}${list} ${word(value)}`);
	mask.value[list] = "";
	later();
}

onMounted(load);
</script>

<template>
	<div v-if="buf" class="backdrop" @mousedown.self="closeModal">
		<div class="modal wide" style="height: auto; max-height: 85vh">
			<div class="modal-head">
				<Icon name="hash" />
				<h2 class="grow">{{ buf.name }}</h2>
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<p v-if="!canEdit" class="hint">{{ $t("You're not an operator here, so this is for looking.") }}</p>

				<div class="field">
					<label>{{ $t("Topic") }}</label>
					<textarea v-if="canEdit || !modes.set.has('t')" v-model="topic" class="textarea" rows="2" :maxlength="info?.topicMax || 390"></textarea>
					<p v-else class="muted">{{ stripFormatting(buf.topic) || "—" }}</p>
					<button v-if="(canEdit || !modes.set.has('t')) && topic !== (buf.topic || '')" class="btn sm primary" style="margin-top: 0.4em" @click="saveTopic">{{ $t("Save topic") }}</button>
				</div>

				<h3>{{ $t("Modes") }} <span class="faint">{{ buf.modes }}</span></h3>
				<template v-for="(text, f) in FLAGS" :key="f">
					<label v-if="info?.flags.includes(f)" class="row mode-row"><input type="checkbox" class="switch" :checked="modes.set.has(f)" :disabled="!canEdit" @change="setFlag(f, $event.target.checked)" /> <span>{{ $t(text) }}</span> <code class="faint">+{{ f }}</code></label>
				</template>
				<div v-if="canEdit" class="row mode-row">
					<span class="grow">{{ $t("Password (key)") }}<span v-if="modes.set.has('k')" class="faint"> · {{ $t("set") }}</span></span>
					<input v-model="key" class="input" style="width: 10em" autocomplete="off" @keydown.enter="setKey" />
					<button class="btn sm" @click="setKey">{{ $t("Set") }}</button>
					<button v-if="modes.set.has('k')" class="btn sm ghost" @click="clearKey">{{ $t("Remove") }}</button>
				</div>
				<div v-if="canEdit" class="row mode-row">
					<span class="grow">{{ $t("User limit (empty: none)") }}</span>
					<input v-model="limit" class="input" style="width: 6em" inputmode="numeric" @keydown.enter="setLimit" />
					<button class="btn sm" @click="setLimit">{{ $t("Set") }}</button>
				</div>

				<p v-if="!info && !error" class="muted">{{ $t("Loading…") }}</p>
				<p v-if="error" class="error-text">{{ error }}</p>
				<template v-for="(list, m) in info?.lists" :key="m">
					<h3>{{ $t(LISTS[m]) }} <span v-if="list.entries" class="faint">{{ list.entries.length }}</span></h3>
					<p v-if="list.error" class="muted">{{ list.error }}</p>
					<template v-else>
						<div v-for="e in list.entries" :key="e.mask" class="row mode-row">
							<span class="grow" style="overflow-wrap: anywhere"><code>{{ e.mask }}</code><span class="faint"> {{ [e.by, e.at && new Date(e.at).toLocaleDateString()].filter(Boolean).join(" · ") }}</span></span>
							<button v-if="canEdit" class="btn sm ghost" @click="change(m, '-', e.mask)">{{ $t("Remove") }}</button>
						</div>
						<p v-if="!list.entries.length" class="muted">{{ $t("None.") }}</p>
						<form v-if="canEdit" class="row mode-row" @submit.prevent="change(m, '+', mask[m])">
							<input v-model="mask[m]" class="input grow" placeholder="nick!user@host" autocapitalize="none" autocorrect="off" spellcheck="false" />
							<button class="btn sm">{{ $t("Add") }}</button>
						</form>
					</template>
				</template>
			</div>
		</div>
	</div>
</template>

<style scoped>
.mode-row { gap: 0.6em; padding: 0.25em 0; align-items: center; flex-wrap: wrap; }
h3 { margin: 1em 0 0.4em; font-size: 1em; }
</style>
