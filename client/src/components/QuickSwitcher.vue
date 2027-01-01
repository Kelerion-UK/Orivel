<script setup>
import { computed, ref } from "vue";
import { state, setActive, closeModal, openQuery, joinChannel, flatBufferOrder, getUser } from "../store.js";
import { fold } from "../lib/format.js";
import { useDialogFocus } from "../lib/dialog-focus.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";

const q = ref("");
const box = ref(null);
useDialogFocus(box);
const sel = ref(0);

function score(name, query) {
	const n = fold(name);
	if (!query) return 1;
	if (n === query) return 100;
	if (n.startsWith(query)) return 50;
	if (n.replace(/^[#&]+/, "").startsWith(query.replace(/^[#&]+/, ""))) return 40;
	if (n.includes(query)) return 20;
	// subsequence
	let i = 0;
	for (const c of n) if (c === query[i]) i++;
	return i === query.length ? 5 : 0;
}

const results = computed(() => {
	const query = fold(q.value.trim());
	const list = flatBufferOrder.value
		.map((id) => state.buffers[id])
		.filter(Boolean)
		.map((b) => ({ b, s: score(b.type === "server" ? state.networks[b.netId]?.name || "" : b.name, query) + (b.highlights ? 8 : b.unread ? 3 : 0) }))
		.filter((x) => x.s > 0)
		.sort((a, b) => b.s - a.s)
		.slice(0, 12)
		.map((x) => ({ kind: "buffer", ...x }));
	const net = state.networks[state.buffers[state.active]?.netId] || Object.values(state.networks)[0];
	if (query && net && !list.some((x) => fold(x.b.name) === query)) {
		if (/^[#&]/.test(q.value.trim())) list.push({ kind: "join", name: q.value.trim(), net });
		else if (/^[^\s#&]+$/.test(q.value.trim())) list.push({ kind: "query", name: q.value.trim(), net });
	}
	return list;
});

function go(r) {
	if (!r) return;
	if (r.kind === "buffer") setActive(r.b.id);
	else if (r.kind === "join") joinChannel(r.net.id, r.name);
	else openQuery(r.net.id, r.name);
	closeModal();
}
function onKey(e) {
	if (e.key === "ArrowDown") {
		e.preventDefault();
		sel.value = (sel.value + 1) % results.value.length;
	} else if (e.key === "ArrowUp") {
		e.preventDefault();
		sel.value = (sel.value - 1 + results.value.length) % results.value.length;
	} else if (e.key === "Enter") {
		e.preventDefault(); // the message box has the cursor by the time the key does its work: it got a blank line
		go(results.value[sel.value]);
	}
}
</script>

<template>
	<div class="backdrop" style="place-items: start center; padding-top: 12vh" @mousedown.self="closeModal">
		<div class="modal" style="width: min(520px, 100%)">
			<div style="padding: 0.7em; border-bottom: 1px solid var(--border)">
				<input ref="box" v-model="q" class="input" :placeholder="$t('Jump to… (channel, nick or network)')" style="font-size: 1.05em; border: 0; background: transparent; box-shadow: none" @keydown="onKey" @input="sel = 0" />
			</div>
			<div style="padding: 0.35em; max-height: 50vh; overflow-y: auto">
				<div v-for="(r, i) in results" :key="i" class="buf-item" :class="{ active: i === sel }" @click="go(r)" @mousemove="sel = i">
					<template v-if="r.kind === 'buffer'">
						<Avatar v-if="r.b.type === 'query'" :nick="r.b.name" :user="getUser(r.b.netId, r.b.name)" :size="22" />
						<Icon v-else :name="r.b.type === 'server' ? 'server' : 'hash'" :size="18" class="faint" />
						<span class="name">{{ r.b.type === "server" ? state.networks[r.b.netId]?.name : r.b.name }}</span>
						<span class="faint" style="font-size: 0.78em">{{ state.networks[r.b.netId]?.name }}</span>
						<span v-if="r.b.highlights" class="badge hl">{{ r.b.highlights }}</span>
						<span v-else-if="r.b.unread" class="badge">{{ r.b.unread }}</span>
					</template>
					<template v-else>
						<Icon name="plus" :size="18" class="faint" />
						<span class="name">{{ r.kind === "join" ? $t("Join") : $t("Message") }} <b>{{ r.name }}</b></span>
						<span class="faint" style="font-size: 0.78em">{{ r.net.name }}</span>
					</template>
				</div>
				<div v-if="!results.length" class="muted" style="padding: 0.8em">{{ $t("No matches") }}</div>
			</div>
			<div class="hint" style="padding: 0.5em 0.9em; border-top: 1px solid var(--border)"><kbd>↑</kbd> <kbd>↓</kbd> {{ $t("navigate ·") }} <kbd>Enter</kbd> {{ $t("open ·") }} <kbd>Esc</kbd> {{ $t("close") }}</div>
		</div>
	</div>
</template>
