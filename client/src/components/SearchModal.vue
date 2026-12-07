<script setup>
import { onMounted, ref } from "vue";
import { state, request, closeModal, setActive } from "../store.js";
import { stripFormatting, nickColor } from "../lib/format.js";
import { formatFull } from "../lib/time.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";

const arg = state.ui.modalArg || {};
const mentions = ref(!!arg.mentions);
const scopeBuf = ref(arg.bufId || null);
const q = ref("");
const results = ref([]);
const busy = ref(false);
let timer;

async function run() {
	busy.value = true;
	let r;
	if (mentions.value) r = await request({ t: "mentions" });
	else if (q.value.trim()) {
		const b = scopeBuf.value ? state.buffers[scopeBuf.value] : null;
		r = await request({ t: "search", query: q.value, netId: b?.netId, bufId: b?.id });
	}
	results.value = r?.results || [];
	busy.value = false;
}
function onInput() {
	clearTimeout(timer);
	timer = setTimeout(run, 250);
}
onMounted(() => mentions.value && run());

async function open(r) {
	if (!state.buffers[r.bufId]) return;
	setActive(r.bufId);
	closeModal();
	// Load messages around the result so it can be shown in context
	const res = await request({ t: "context", netId: r.netId, bufId: r.bufId, time: r.msg.time });
	if (res?.messages) {
		const list = state.messages[r.bufId] || (state.messages[r.bufId] = []);
		const ids = new Set(list.map((m) => m.id));
		list.push(...res.messages.filter((m) => !ids.has(m.id)));
		list.sort((a, b) => a.time - b.time);
	}
	setTimeout(() => {
		const el = document.querySelector(`[data-id="${CSS.escape(r.msg.id)}"]`);
		el?.scrollIntoView({ block: "center" });
		el?.classList.add("flash");
	}, 120);
}

function highlight(text) {
	const plain = stripFormatting(text);
	const words = q.value.replace(/from:\S+/, "").trim().split(/\s+/).filter(Boolean);
	if (!words.length) return [{ t: plain }];
	const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
	return plain.split(re).map((t, i) => ({ t, m: i % 2 === 1 }));
}
</script>

<template>
	<div class="backdrop" style="place-items: start center; padding-top: 8vh" @mousedown.self="closeModal">
		<div class="modal wide" style="height: auto; max-height: 80vh">
			<div class="modal-head">
				<div class="seg">
					<button :class="{ on: !mentions }" @click="mentions = false; results = []">{{ $t("Search") }}</button>
					<button :class="{ on: mentions }" @click="mentions = true; run()"><Icon name="at" :size="14" /> {{ $t("Mentions") }}</button>
				</div>
				<input v-if="!mentions" v-model="q" class="input grow" :placeholder="$t('Search messages…  (from:nick supported)')" autofocus @input="onInput" @keydown.enter="run" />
				<div v-else class="grow muted">{{ $t("Messages that highlighted you") }}</div>
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div v-if="!mentions && arg.bufId" style="padding: 0.4em 1.2em; border-bottom: 1px solid var(--border)">
				<label class="row" style="font-size: 0.88em"><input type="checkbox" class="switch" :checked="!!scopeBuf" @change="scopeBuf = $event.target.checked ? arg.bufId : null; run()" /> {{ $t("Only in {name}", { name: state.buffers[arg.bufId]?.name }) }}</label>
			</div>
			<div class="modal-body" style="padding: 0.4em 0">
				<div v-if="busy" class="muted" style="padding: 1em 1.2em">{{ $t("Searching…") }}</div>
				<div v-else-if="!results.length && (q || mentions)" class="muted" style="padding: 1em 1.2em">{{ $t("No results.") }}</div>
				<div v-for="r in results" :key="r.netId + r.msg.id" class="msg first" style="cursor: pointer" @click="open(r)">
					<div class="gutter"><Avatar :nick="r.msg.nick || '?'" :size="36" /></div>
					<div class="msg-head">
						<span class="msg-nick" :style="{ color: nickColor(r.msg.nick || '') }">{{ r.msg.nick }}</span>
						<span class="chip">{{ r.buffer }}</span>
						<span class="faint" style="font-size: 0.75em">{{ r.network }}</span>
						<span class="msg-time">{{ formatFull(r.msg.time) }}</span>
					</div>
					<div class="msg-text"><template v-for="(p, i) in highlight(r.msg.text)" :key="i"><mark v-if="p.m" style="background: color-mix(in srgb, var(--accent) 35%, transparent); color: inherit; border-radius: 3px">{{ p.t }}</mark><template v-else>{{ p.t }}</template></template></div>
				</div>
			</div>
		</div>
	</div>
</template>
