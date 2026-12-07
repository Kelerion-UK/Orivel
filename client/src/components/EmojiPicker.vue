<script setup>
import { computed, ref } from "vue";
import { EMOJI, QUICK_REACTIONS } from "../lib/emoji.js";

const emit = defineEmits(["pick"]);
const q = ref("");
const groups = computed(() => {
	const s = q.value.trim().toLowerCase();
	return Object.entries(EMOJI)
		.map(([name, map]) => {
			const seen = new Set();
			const items = Object.entries(map)
				.filter(([k, v]) => (!s || k.includes(s)) && !seen.has(v) && seen.add(v))
				.map(([k, v]) => ({ k, v }));
			return { name, items };
		})
		.filter((g) => g.items.length);
});
</script>

<template>
	<div class="popover" style="width: 300px; padding: 0.5em; z-index: 40" @click.stop>
		<input v-model="q" class="input" :placeholder="$t('Search emoji…')" style="margin-bottom: 0.4em" autofocus />
		<div v-if="!q" style="display: flex; gap: 2px; margin-bottom: 0.3em">
			<button v-for="e in QUICK_REACTIONS" :key="e" class="quick" :data-emoji="e" style="font-size: 1.25em; width: 34px; height: 34px; border: 0; background: none; cursor: pointer; border-radius: 6px" @click="emit('pick', e)">{{ e }}</button>
		</div>
		<div style="max-height: 240px; overflow-y: auto">
			<div v-for="g in groups" :key="g.name">
				<div class="section-label" style="padding-left: 0.2em">{{ g.name }}</div>
				<div style="display: grid; grid-template-columns: repeat(8, 1fr)">
					<button v-for="it in g.items" :key="it.k" :data-emoji="it.v" :title="':' + it.k + ':'" style="font-size: 1.25em; height: 34px; border: 0; background: none; cursor: pointer; border-radius: 6px" @click="emit('pick', it.v)">{{ it.v }}</button>
				</div>
			</div>
		</div>
	</div>
</template>
