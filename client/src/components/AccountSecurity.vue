<script setup>
// Settings → Profile: your password, sign-in codes (two-factor) and passkeys.
import { onMounted, reactive, ref } from "vue";
import { t } from "../lib/i18n.js";
import { request, toast } from "../store.js";
import { passkeysSupported, createPasskey } from "../lib/passkey.js";

const info = ref(null);
const open = ref(""); // which form is showing: "password" | "totp" | "totp-off" | "passkey" | "remove:<id>"
const f = reactive({ password: "", next: "", again: "", code: "", name: "" });
const setup = ref(null); // { secret, uri }
const codes = ref(null); // recovery codes, shown once
const error = ref("");
const busy = ref(false);

const ask = async (action, extra = {}) => (await request({ t: "account", action, ...extra })) || { ok: false, error: t("No answer from the server") };

function show(which) {
	open.value = open.value === which ? "" : which;
	Object.assign(f, { password: "", next: "", again: "", code: "", name: "" });
	setup.value = null;
	error.value = "";
}

async function run(fn) {
	error.value = "";
	busy.value = true;
	try {
		await fn();
	} catch (e) {
		if (e.name !== "NotAllowedError") error.value = e.message;
	} finally {
		busy.value = false;
	}
}
const must = (r) => {
	if (!r.ok) throw new Error(r.error);
	return r;
};

const changePassword = () =>
	run(async () => {
		if (f.next !== f.again) throw new Error(t("The two new passwords don't match"));
		must(await ask("password", { password: f.password, next: f.next }));
		show("");
		toast(t("Password changed. Other devices were signed out."));
	});
const startTotp = () => run(async () => (setup.value = must(await ask("totp-setup", { password: f.password }))));
const enableTotp = () =>
	run(async () => {
		const r = must(await ask("totp-enable", { code: f.code }));
		info.value = r;
		codes.value = r.codes;
		show("");
	});
const disableTotp = () =>
	run(async () => {
		info.value = must(await ask("totp-disable", { password: f.password }));
		codes.value = null;
		show("");
	});
const addPasskey = () =>
	run(async () => {
		const options = must(await ask("passkey-options", { password: f.password }));
		const credential = await createPasskey(options);
		info.value = must(await ask("passkey-add", { credential, name: f.name.trim() || t("Passkey") }));
		show("");
	});
const removePasskey = (id) =>
	run(async () => {
		info.value = must(await ask("passkey-remove", { id, password: f.password }));
		show("");
	});
const copyCodes = () => {
	navigator.clipboard?.writeText(codes.value.join("\n"));
	toast(t("Copied"));
};

onMounted(async () => {
	const r = await ask("status");
	if (r.ok) info.value = r;
});
</script>

<template>
	<div v-if="info" class="security">
		<h3>{{ $t("Sign-in security") }}</h3>

		<div class="sec-row">
			<span class="grow"><b>{{ $t("Password") }}</b></span>
			<button class="btn sm" @click="show('password')">{{ $t("Change…") }}</button>
		</div>
		<form v-if="open === 'password'" class="sec-form" @submit.prevent="changePassword">
			<input v-model="f.password" class="input" type="password" autocomplete="current-password" :placeholder="$t('Current password')" required />
			<input v-model="f.next" class="input" type="password" autocomplete="new-password" :placeholder="$t('New password (8 or more characters)')" minlength="8" required />
			<input v-model="f.again" class="input" type="password" autocomplete="new-password" :placeholder="$t('New password again')" required />
			<button class="btn sm primary" :disabled="busy">{{ $t("Change password") }}</button>
		</form>

		<div class="sec-row">
			<span class="grow">
				<b>{{ $t("Two-factor sign-in codes") }}</b>
				<span class="faint"> · {{ info.totp ? $t("on, {n} recovery codes left", { n: info.recoveryLeft }) : $t("off") }}</span>
			</span>
			<button class="btn sm" @click="show(info.totp ? 'totp-off' : 'totp')">{{ info.totp ? $t("Turn off…") : $t("Turn on…") }}</button>
		</div>
		<form v-if="open === 'totp' && !setup" class="sec-form" @submit.prevent="startTotp">
			<input v-model="f.password" class="input" type="password" autocomplete="current-password" :placeholder="$t('Current password')" required />
			<button class="btn sm primary" :disabled="busy">{{ $t("Continue") }}</button>
		</form>
		<form v-if="open === 'totp' && setup" class="sec-form" @submit.prevent="enableTotp">
			<p class="hint">{{ $t("Add this key to an authenticator app, then enter the 6-digit code it shows.") }}</p>
			<code class="secret">{{ setup.secret.match(/.{1,4}/g).join(" ") }}</code>
			<a :href="setup.uri">{{ $t("Open in an authenticator app on this device") }}</a>
			<input v-model="f.code" class="input" inputmode="numeric" autocomplete="one-time-code" :placeholder="$t('6-digit code')" required />
			<button class="btn sm primary" :disabled="busy">{{ $t("Turn on") }}</button>
		</form>
		<form v-if="open === 'totp-off'" class="sec-form" @submit.prevent="disableTotp">
			<input v-model="f.password" class="input" type="password" autocomplete="current-password" :placeholder="$t('Current password')" required />
			<button class="btn sm danger" :disabled="busy">{{ $t("Turn off") }}</button>
		</form>
		<div v-if="codes" class="sec-form">
			<p class="hint">{{ $t("Recovery codes: each works once if you lose your authenticator. Save them now, they aren't shown again.") }}</p>
			<code class="secret">{{ codes.join("  ") }}</code>
			<button class="btn sm" @click="copyCodes">{{ $t("Copy") }}</button>
		</div>

		<div class="sec-row">
			<span class="grow"><b>{{ $t("Passkeys") }}</b><span class="faint"> · {{ $t("sign in with your fingerprint, face or device PIN") }}</span></span>
			<button v-if="passkeysSupported()" class="btn sm" @click="show('passkey')">{{ $t("Add…") }}</button>
		</div>
		<form v-if="open === 'passkey'" class="sec-form" @submit.prevent="addPasskey">
			<input v-model="f.name" class="input" maxlength="60" :placeholder="$t('Name, e.g. My phone')" />
			<input v-model="f.password" class="input" type="password" autocomplete="current-password" :placeholder="$t('Current password')" required />
			<button class="btn sm primary" :disabled="busy">{{ $t("Add passkey") }}</button>
		</form>
		<template v-for="k in info.passkeys" :key="k.id">
			<div class="sec-row">
				<span class="grow">{{ k.name }}<span class="faint"> · {{ k.rpId }} · {{ new Date(k.added).toLocaleDateString() }}</span></span>
				<button class="btn sm ghost" @click="show('remove:' + k.id)">{{ $t("Remove…") }}</button>
			</div>
			<form v-if="open === 'remove:' + k.id" class="sec-form" @submit.prevent="removePasskey(k.id)">
				<input v-model="f.password" class="input" type="password" autocomplete="current-password" :placeholder="$t('Current password')" required />
				<button class="btn sm danger" :disabled="busy">{{ $t("Remove") }}</button>
			</form>
		</template>
		<p v-if="error" class="error-text">{{ error }}</p>
	</div>
</template>

<style scoped>
.security { margin-top: 1.6em; padding-top: 1em; border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2)); }
.security h3 { margin: 0 0 0.5em; font-size: 1em; }
.sec-row { display: flex; align-items: center; gap: 0.6em; padding: 0.35em 0; }
.sec-form { display: flex; flex-direction: column; gap: 0.5em; align-items: flex-start; margin: 0.3em 0 0.8em; }
.sec-form .input { max-width: 22em; width: 100%; }
.secret { user-select: all; word-break: break-all; white-space: pre-wrap; }
</style>
