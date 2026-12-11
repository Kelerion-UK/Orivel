<script setup>
// Encrypted history, "account" mode: the key opens with the password. Asked for when this browser has no copy
// of it yet (a passkey sign-in, or encryption turned on after signing in).
import { ref } from "vue";
import { t } from "../lib/i18n.js";
import { request, state } from "../store.js";

const password = ref("");
const busy = ref(false);
const error = ref("");
const open = ref(false);

async function unlock() {
	if (!password.value || busy.value) return;
	busy.value = true;
	error.value = "";
	const r = await request({ t: "history-unlock", password: password.value }).catch(() => null);
	busy.value = false;
	password.value = "";
	if (r?.ok) location.reload(); // loads the history that can now be read
	else error.value = r?.error ? t(r.error) : t("No answer from the server");
}
</script>

<template>
	<div class="conn-banner" style="background: var(--bg-elevated); color: var(--text); border-bottom: 1px solid var(--accent)">
		<template v-if="!open">
			{{ state.historyLock === "enrol" ? $t("Your message history can be encrypted with a key only you can open.") : $t("Your message history is locked.") }}
			<button class="btn sm" style="margin-left: 0.6em; padding: 0.1em 0.7em" @click="open = true">{{ state.historyLock === "enrol" ? $t("Set it up") : $t("Unlock") }}</button>
		</template>
		<form v-else style="display: inline-flex; gap: 0.5em; align-items: center; flex-wrap: wrap; justify-content: center" @submit.prevent="unlock">
			<label for="history-password">{{ $t("Your Orivel password") }}</label>
			<input id="history-password" v-model="password" type="password" class="input" autocomplete="current-password" style="width: 14em; padding: 0.2em 0.5em" />
			<button class="btn sm primary" type="submit" :disabled="busy || !password">{{ $t("Unlock") }}</button>
			<button class="btn sm ghost" type="button" @click="open = false">{{ $t("Not now") }}</button>
			<span v-if="state.historyLock === 'enrol'" class="muted" style="flex-basis: 100%">{{ $t("If you forget your password, and no signed-in browser is left, the history cannot be recovered.") }}</span>
			<span v-if="error" style="color: var(--danger); flex-basis: 100%">{{ error }}</span>
		</form>
	</div>
</template>
