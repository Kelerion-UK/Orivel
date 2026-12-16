<script setup>
// Settings → Privacy → Hidden lines. The opposite of highlights: a line from someone else that matches
// a rule is dropped by the server, so it never appears, never counts as unread and never notifies.
import { computed, ref } from "vue";
import { state } from "../store.js";
import { compileHider, ruleRegex } from "../../../server/highlight.js";
import Icon from "./Icon.vue";

const props = defineProps({ cfg: Object });
const nets = computed(() => Object.values(state.networks));

const newWord = ref("");
function addRule() {
	const pattern = newWord.value.trim();
	if (!pattern) return;
	props.cfg.hideRules.push({ id: Math.random().toString(36).slice(2, 10), pattern, match: "anywhere", caseSensitive: false, network: null, channels: "", enabled: true });
	newWord.value = "";
}
const errorFor = (r) => (r.pattern.trim() ? ruleRegex(r).error : null);

const sample = ref("");
const tryHidden = computed(() => (sample.value ? compileHider(props.cfg.hideRules)(sample.value, { fromNick: "someone", channel: "#channel" }) : null));
const MATCH_LABELS = { word: /* i18n */ "Whole word", anywhere: /* i18n */ "Anywhere", regex: /* i18n */ "Regex" };
</script>

<template>
	<div class="hl">
		<h3 class="settings-h">{{ $t("Hidden lines") }}</h3>
		<p class="hint">{{ $t("A line from someone else that contains one of these is never shown, never counted as unread and never notifies you. It isn't saved either, so it won't come back in your history. Lines already saved stay. Your own lines are never hidden. * is a wildcard.") }}</p>
		<div class="hl-rules">
			<div v-for="(r, i) in cfg.hideRules" :key="r.id" class="hl-rule" :class="{ off: !r.enabled }">
				<div class="hl-line">
					<input v-model="r.enabled" type="checkbox" class="switch sm" :title="r.enabled ? $t('On') : $t('Off')" />
					<input v-model="r.pattern" class="input hl-pattern" autocapitalize="none" autocorrect="off" spellcheck="false" :class="{ bad: errorFor(r) }" />
					<div class="seg sm">
						<button v-for="(label, k) in MATCH_LABELS" :key="k" :class="{ on: r.match === k }" @click="r.match = k">{{ $t(label) }}</button>
					</div>
					<button class="btn sm hl-case" :class="{ primary: r.caseSensitive }" :title="r.caseSensitive ? $t('Case-sensitive') : $t('Any case')" @click="r.caseSensitive = !r.caseSensitive">{{ $t("Aa") }}</button>
					<button class="btn sm ghost icon" :title="$t('Remove')" @click="cfg.hideRules.splice(i, 1)"><Icon name="trash" :size="15" /></button>
				</div>
				<div class="hl-line hl-where">
					<span class="faint">{{ $t("in") }}</span>
					<select v-model="r.network" class="select sm">
						<option :value="null">{{ $t("all networks") }}</option>
						<option v-for="n in nets" :key="n.id" :value="n.id">{{ n.name }}</option>
					</select>
					<input v-model="r.channels" class="input sm grow" :placeholder="$t('every channel and DM — or e.g. #ops, #help-*')" autocapitalize="none" autocorrect="off" spellcheck="false" />
				</div>
				<div v-if="errorFor(r)" class="hl-error">{{ errorFor(r) }}</div>
			</div>
			<form class="row hl-add" @submit.prevent="addRule">
				<input v-model="newWord" class="input grow" :placeholder="$t('Add a word or sentence to hide…')" autocapitalize="none" autocorrect="off" spellcheck="false" />
				<button class="btn sm primary" :disabled="!newWord.trim()">{{ $t("Add") }}</button>
			</form>
		</div>
		<div class="hl-try">
			<label>{{ $t("Try it") }}</label>
			<input v-model="sample" class="input grow" :placeholder="$t('Type a line to see if it would be hidden')" />
			<div v-if="tryHidden !== null" class="hl-result" :class="{ hit: tryHidden }">
				<b>{{ tryHidden ? $t("Hidden") : $t("Shown") }}</b>
			</div>
		</div>
	</div>
</template>
