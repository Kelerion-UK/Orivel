<script setup>
import { ref } from "vue";
import { state, login, passkeySignIn, guestJoin, brandName } from "../store.js";
import { passkeysSupported } from "../lib/passkey.js";

const username = ref("");
const password = ref("");
const error = ref("");
const busy = ref(false);
const code = ref("");
const needCode = ref(false); // this account has sign-in codes on

async function withPasskey() {
	error.value = "";
	busy.value = true;
	try {
		await passkeySignIn();
	} catch (e) {
		if (e.name !== "NotAllowedError") error.value = e.message; // NotAllowedError: you cancelled
	} finally {
		busy.value = false;
	}
}

// Guest chat (public web chat on its own port)
// Last nickname used here, else a suggestion from the server ("ExampleChat48213")
const nick = ref(localStorage.getItem("orivel.guestNick") || state.guest?.defaultNick || "");
const channels = ref((state.guest?.channels || []).join(" "));
const registered = ref(false);
const nickPass = ref("");

async function submit() {
	error.value = "";
	busy.value = true;
	try {
		if (state.guest) {
			localStorage.setItem("orivel.guestNick", nick.value.trim());
			await guestJoin(nick.value.trim(), channels.value.split(/[\s,]+/).filter(Boolean), registered.value ? nickPass.value : null);
		} else await login(username.value.trim(), password.value, needCode.value ? code.value : undefined);
	} catch (e) {
		const asking = e.need === "code" && !needCode.value; // the first time it's a question, not an error
		if (e.need === "code") needCode.value = true;
		error.value = asking ? "" : e.message;
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<div class="login-wrap">
		<form v-if="state.guest" class="login-card" @submit.prevent="submit">
			<img src="/icon.svg" width="52" height="52" alt="" />
			<h1>{{ brandName() }}</h1>
			<p class="muted" style="margin-top: 0">{{ $t("Pick a nickname and you're in.") }}</p>
			<div class="field">
				<label for="n">{{ $t("Nickname") }}</label>
				<input id="n" v-model="nick" class="input" autocomplete="nickname" maxlength="30" autofocus required autocapitalize="none" autocorrect="off" spellcheck="false" />
			</div>
			<div class="field">
				<label for="c">{{ $t("Channels") }}</label>
				<input id="c" v-model="channels" class="input" autocapitalize="none" autocorrect="off" spellcheck="false" :placeholder="$t('#chat')" />
			</div>
			<label class="row" style="gap: 0.5em; margin: 0.2em 0 0.8em; font-size: 0.92em"><input v-model="registered" type="checkbox" /> {{ $t("My nickname is registered") }}</label>
			<div v-if="registered" class="field">
				<label for="np">{{ $t("NickServ password") }}</label>
				<input id="np" v-model="nickPass" class="input" type="password" autocomplete="current-password" />
			</div>
			<div v-if="error" class="error-text">{{ error }}</div>
			<button class="btn primary" style="width: 100%" :disabled="busy">{{ busy ? $t("Checking your browser & connecting…") : $t("Start chatting") }}</button>
			<p class="faint" style="font-size: 0.8em; margin: 0.9em 0 0">{{ $t("Nothing is kept after you leave.") }}</p>
		</form>
		<form v-else class="login-card" @submit.prevent="submit">
			<img src="/icon.svg" width="52" height="52" alt="" />
			<h1>{{ brandName() }}</h1>
			<p class="muted" style="margin-top: 0">{{ $t("Sign in to your always-on IRC.") }}</p>
			<div class="field">
				<label for="u">{{ $t("Username") }}</label>
				<input id="u" v-model="username" class="input" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus required />
			</div>
			<div class="field">
				<label for="p">{{ $t("Password") }}</label>
				<input id="p" v-model="password" class="input" type="password" autocomplete="current-password" required />
			</div>
			<div v-if="needCode" class="field">
				<label for="o">{{ $t("Code from your authenticator app (or a recovery code)") }}</label>
				<input id="o" v-model="code" class="input" autocomplete="one-time-code" inputmode="text" autofocus required autocapitalize="none" autocorrect="off" spellcheck="false" />
			</div>
			<div v-if="error" class="error-text">{{ error }}</div>
			<button class="btn primary" style="width: 100%" :disabled="busy">{{ busy ? $t("Signing in…") : $t("Sign in") }}</button>
			<button v-if="passkeysSupported()" type="button" class="btn ghost" style="width: 100%; margin-top: 0.5em" :disabled="busy" @click="withPasskey">{{ $t("Sign in with a passkey") }}</button>
		</form>
	</div>
</template>
