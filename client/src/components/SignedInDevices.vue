<script setup>
import { t, t as tr, i18n } from "../lib/i18n.js";
// Settings → Profile: every browser signed in to this account, with a way to sign others out.
// Signing one out ends its sign-in, closes its windows and stops its push notifications.
import { onMounted, ref } from "vue";
import { request, toast } from "../store.js";

const list = ref(null);
const busy = ref(false);

async function load() {
	const r = await request({ t: "sessions" });
	list.value = r?.ok ? r.list : [];
}

async function signOut(id) {
	busy.value = true;
	const r = await request({ t: "session-signout", id });
	busy.value = false;
	if (!r?.ok) return toast(t("Couldn't sign that out"), "error");
	list.value = r.list;
	toast(r.removed === 1 ? t("Signed out") : t("Signed out {removed} devices", { removed: r.removed }));
}

function when(t) {
	if (!t) return "";
	const s = (Date.now() - t) / 1000;
	if (s < 120) return tr("just now");
	const rtf = new Intl.RelativeTimeFormat(i18n.lang, { numeric: "auto", style: "short" });
	if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
	if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
	return new Date(t).toLocaleDateString(i18n.lang);
}

onMounted(load);
</script>

<template>
	<div class="signed-in">
		<h3>{{ $t("Signed-in devices") }}</h3>
		<p v-if="!list" class="muted">{{ $t("Loading…") }}</p>
		<template v-else>
			<div v-for="s in list" :key="s.id" class="push-device">
				<span>
					<b>{{ s.device }}</b>
					<span class="faint"> · {{ s.ip || $t("unknown address") }} · {{ s.current ? $t("this device") : s.online ? $t("open now") : $t("last used {when}", { when: when(s.lastUsed) }) }}</span>
				</span>
				<button v-if="!s.current" class="btn sm ghost" :disabled="busy" @click="signOut(s.id)">{{ $t("Sign out") }}</button>
			</div>
			<div v-if="list.filter((s) => !s.current).length > 1" style="margin-top: 0.5em">
				<button class="btn sm" :disabled="busy" @click="signOut('others')">{{ $t("Sign out all other devices") }}</button>
			</div>
			<p class="hint" style="margin: 0.5em 0 0">{{ $t("Signing a device out closes Orivel there and stops its push notifications. Your IRC connections stay up.") }}</p>
		</template>
	</div>
</template>

<style scoped>
.signed-in { margin-top: 1.6em; padding-top: 1em; border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2)); }
.signed-in h3 { margin: 0 0 0.5em; font-size: 1em; }
.signed-in .push-device { padding: 0.35em 0; }
</style>
