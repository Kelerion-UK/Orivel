<script setup>
import { t, i18n } from "../lib/i18n.js";
// Settings → Account: files this account uploaded (pastes, images, voice notes), with a way to delete them.
// Avatars aren't listed: uploading a new one replaces the old.
import { computed, onMounted, ref } from "vue";
import { request, state, toast } from "../store.js";

const list = ref(null);
const busy = ref(false);
const shown = computed(() => state.server.uploads || list.value?.length);

async function load() {
	const r = await request({ t: "uploads" });
	list.value = r?.ok ? r.list : [];
}

async function remove(id) {
	const q = id === "all" ? t("Delete all {n} of your uploads? Links to them stop working.", { n: list.value.length }) : t("Delete this file? Links to it stop working.");
	if (!confirm(q)) return;
	busy.value = true;
	const r = await request({ t: "upload-delete", id });
	busy.value = false;
	if (!r?.ok) return toast(t("Couldn't delete that"), "error");
	list.value = r.list;
	toast(r.removed === 1 ? t("Deleted") : t("Deleted {removed} files", { removed: r.removed }));
}

function size(n) {
	if (n < 1024) return n + " B";
	if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
	return (n / 1024 / 1024).toFixed(1) + " MB";
}

onMounted(load);
</script>

<template>
	<div v-if="shown" class="my-uploads">
		<h3>{{ $t("Your uploads") }}</h3>
		<p v-if="!list" class="muted">{{ $t("Loading…") }}</p>
		<template v-else>
			<p v-if="!list.length" class="faint">{{ $t("Nothing uploaded yet.") }}</p>
			<div v-for="u in list" :key="u.id" class="push-device">
				<span class="upload-name">
					<a :href="u.path" target="_blank" rel="noopener">{{ u.name }}</a>
					<span class="faint"> · {{ size(u.size) }} · {{ new Date(u.time).toLocaleDateString(i18n.lang) }}</span>
				</span>
				<button class="btn sm ghost" :disabled="busy" @click="remove(u.id)">{{ $t("Delete") }}</button>
			</div>
			<div v-if="list.length > 1" style="margin-top: 0.5em">
				<button class="btn sm" :disabled="busy" @click="remove('all')">{{ $t("Delete all uploads") }}</button>
			</div>
			<p class="hint" style="margin: 0.5em 0 0">
				{{ $t("Anyone with the link can open these files.") }}
				<template v-if="state.server.uploadsMaxAgeDays">{{ $t("This server deletes them after {days} days.", { days: state.server.uploadsMaxAgeDays }) }}</template>
			</p>
		</template>
	</div>
</template>

<style scoped>
.my-uploads { margin-top: 1.6em; padding-top: 1em; border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2)); }
.my-uploads h3 { margin: 0 0 0.5em; font-size: 1em; }
.my-uploads .push-device { padding: 0.35em 0; display: flex; align-items: center; justify-content: space-between; gap: 0.5em; }
.upload-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
