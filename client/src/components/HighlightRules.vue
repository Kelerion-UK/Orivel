<script setup>
// Settings → Notifications → Highlights. Edits `cfg` (highlightNick, highlightRules, highlightExceptions);
// the "Try it" box uses the very same matcher as the server.
import { computed, onMounted, ref } from "vue";
import { state, request, openModal } from "../store.js";
import { compileColours, countByRule } from "../lib/rule-mentions.js";
import { compileHighlighter, ruleRegex } from "../../../server/highlight.js";
import Icon from "./Icon.vue";

const props = defineProps({ cfg: Object });
const nets = computed(() => Object.values(state.networks));
const myNicks = computed(() => [...new Set(nets.value.map((n) => n.nick).filter(Boolean))]);

const newWord = ref("");
function addRule() {
	const pattern = newWord.value.trim();
	if (!pattern) return;
	props.cfg.highlightRules.push({ id: Math.random().toString(36).slice(2, 10), pattern, match: "word", caseSensitive: false, network: null, channels: "", enabled: true });
	newWord.value = "";
}
function removeRule(i) {
	props.cfg.highlightRules.splice(i, 1);
}
// How many of your recent mentions each rule matches; the number opens Mentions showing just those
const mentions = ref(null);
onMounted(async () => {
	const r = await request({ t: "mentions" });
	mentions.value = r?.results || [];
});
const counts = computed(() => (mentions.value ? countByRule(props.cfg.highlightRules, mentions.value, props.cfg.highlightExceptions) : {}));
function showMentions(r) {
	openModal("search", { mode: "mentions", rule: JSON.parse(JSON.stringify(r)), exceptions: [...props.cfg.highlightExceptions] });
}
// What the colour picker opens on when a rule has no colour of its own (it only takes #rrggbb)
function themeColour() {
	const v = getComputedStyle(document.documentElement).getPropertyValue("--mention-border").trim();
	return /^#[0-9a-f]{6}/i.test(v) ? v.slice(0, 7) : "#8b7cff";
}
const errorFor = (r) => (r.pattern.trim() ? ruleRegex(r).error : null);

const newException = ref("");
function addException() {
	const v = newException.value.trim();
	if (v && !props.cfg.highlightExceptions.includes(v)) props.cfg.highlightExceptions.push(v);
	newException.value = "";
}

// ---- Try it ----
const sample = ref("");
const sampleFrom = ref("someone");
const sampleWhere = ref("#channel");
const sampleNet = ref(nets.value[0]?.id || null);
const tryResult = computed(() => {
	if (!sample.value) return null;
	const match = compileHighlighter({ rules: props.cfg.highlightRules, exceptions: props.cfg.highlightExceptions, highlightNick: props.cfg.highlightNick });
	const net = state.networks[sampleNet.value];
	const hits = match(sample.value, { myNick: net?.nick || myNicks.value[0], fromNick: sampleFrom.value, channel: sampleWhere.value, networkId: sampleNet.value });
	// split the sample into plain and matched parts
	const parts = [];
	let at = 0;
	for (const h of hits) {
		if (h.index < at) continue;
		if (h.index > at) parts.push({ text: sample.value.slice(at, h.index) });
		parts.push({ text: sample.value.substr(h.index, h.length), hit: true });
		at = h.index + h.length;
	}
	if (at < sample.value.length) parts.push({ text: sample.value.slice(at) });
	const colour = hits.length ? compileColours(props.cfg.highlightRules)({ text: sample.value, nick: sampleFrom.value, highlight: true }, sampleWhere.value, sampleNet.value) : null;
	return { hit: hits.length > 0, parts, colour };
});
const MATCH_LABELS = { word: /* i18n */ "Whole word", anywhere: /* i18n */ "Anywhere", regex: /* i18n */ "Regex" };
const MATCH_HINTS = {
	word: /* i18n */ "Matches it as a separate word. * is a wildcard: kel* matches kelvin",
	anywhere: /* i18n */ "Also inside other words: deploy matches redeploying",
	regex: /* i18n */ "A regular expression, e.g. \\b(outage|down)\\b",
};
</script>

<template>
	<div class="hl">
		<h3 class="settings-h">{{ $t("Highlights") }}</h3>
		<section class="hl-box">
			<h4>{{ $t("Words to highlight") }}</h4>
			<div class="setting-row">
				<div class="s-text">
					<b>{{ $t("Highlight my nick") }}</b>
					<span>{{ myNicks.length ? myNicks.join(", ") : $t("Your nick on each network") }}</span>
				</div>
				<input v-model="cfg.highlightNick" type="checkbox" class="switch" />
			</div>

			<div class="hl-rules">
				<div v-for="(r, i) in cfg.highlightRules" :key="r.id" class="hl-rule" :class="{ off: !r.enabled }">
					<div class="hl-line">
						<input v-model="r.enabled" type="checkbox" class="switch sm" :title="r.enabled ? $t('On') : $t('Off')" />
						<input v-model="r.pattern" class="input hl-pattern" autocapitalize="none" autocorrect="off" spellcheck="false" :class="{ bad: errorFor(r) }" />
						<div class="seg sm" :title="$t(MATCH_HINTS[r.match])">
							<button v-for="(label, k) in MATCH_LABELS" :key="k" :class="{ on: r.match === k }" @click="r.match = k">{{ $t(label) }}</button>
						</div>
						<button class="btn sm hl-case" :class="{ primary: r.caseSensitive }" :title="r.caseSensitive ? $t('Case-sensitive') : $t('Any case')" @click="r.caseSensitive = !r.caseSensitive">{{ $t("Aa") }}</button>
						<label class="hl-colour" :class="{ set: r.color }" :style="{ '--c': r.color || 'var(--mention-border)' }" :title="$t('Highlight colour')">
							<input type="color" :value="r.color || themeColour()" :aria-label="$t('Highlight colour')" @input="r.color = $event.target.value" />
						</label>
						<button v-if="r.color" class="btn sm ghost icon" :title="$t('Use the theme\'s colour')" :aria-label="$t('Use the theme\'s colour')" @click="delete r.color"><Icon name="x" :size="13" /></button>
						<button v-if="counts[r.id] != null" class="btn sm hl-count" :class="{ ghost: !counts[r.id] }" :disabled="!counts[r.id]" :title="$t('Your recent mentions this matches — click to see them')" @click="showMentions(r)">{{ counts[r.id] }}</button>
						<button class="btn sm ghost icon" :title="$t('Remove')" @click="removeRule(i)"><Icon name="trash" :size="15" /></button>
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
					<input v-model="newWord" class="input grow" :placeholder="$t('Add a word or phrase to highlight…')" autocapitalize="none" autocorrect="off" spellcheck="false" />
					<button class="btn sm primary" :disabled="!newWord.trim()">{{ $t("Add") }}</button>
				</form>
			</div>
		</section>

		<section class="hl-box">
			<h4>{{ $t("Never highlight messages from") }}</h4>
			<div class="chips">
				<span v-for="(x, i) in cfg.highlightExceptions" :key="x" class="chip">{{ x }}<button title="Remove" @click="cfg.highlightExceptions.splice(i, 1)">×</button></span>
				<form @submit.prevent="addException"><input v-model="newException" class="input sm" :placeholder="$t('e.g. *Serv, *bot, Nick')" autocapitalize="none" autocorrect="off" spellcheck="false" /></form>
			</div>
			<span class="hint">{{ $t("Nicks or masks; * is a wildcard. Handy for bots and services that repeat your nick.") }}</span>
			<span class="hint">{{ $t("To silence a whole conversation instead, mute it from its ⋯ button.") }}</span>
		</section>

		<section class="hl-box hl-try">
			<h4>{{ $t("Try it") }}</h4>
			<div class="row" style="gap: 0.4em; flex-wrap: wrap">
				<input v-model="sample" class="input grow" :placeholder="$t('Type a message to see if it would highlight')" />
				<input v-model="sampleFrom" class="input sm" style="width: 8em" :title="$t('From')" :placeholder="$t('from')" />
				<input v-model="sampleWhere" class="input sm" style="width: 8em" :title="$t('In')" :placeholder="$t('#channel')" />
				<select v-if="nets.length > 1" v-model="sampleNet" class="select sm" :title="$t('Network')">
					<option v-for="n in nets" :key="n.id" :value="n.id">{{ n.name }}</option>
				</select>
			</div>
			<div v-if="tryResult" class="hl-result" :class="{ hit: tryResult.hit }" :style="tryResult.colour ? { '--mention-border': tryResult.colour, '--mention-bg': `color-mix(in srgb, ${tryResult.colour} 20%, transparent)` } : null">
				<b>{{ tryResult.hit ? $t("Highlights") : $t("Doesn't highlight") }}</b>
				<span class="hl-sample"><template v-for="(p, i) in tryResult.parts" :key="i"><mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></span>
			</div>
		</section>
	</div>
</template>
