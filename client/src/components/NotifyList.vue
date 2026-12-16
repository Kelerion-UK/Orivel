<script setup>
import { t } from "../lib/i18n.js";
// The notify list for one network: add someone by nick, remove people, see who's online, open a DM.
// The same list as /notify and right-click → Add to notify list.
import { computed, nextTick, onMounted, ref } from "vue";
import { state, request, send, closeModal, getUser, setActive } from "../store.js";
import Icon from "./Icon.vue";
import Avatar from "./Avatar.vue";

const netId = state.ui.modalArg?.netId;
const net = computed(() => state.networks[netId]);
const input = ref(null);
const nick = ref("");
const error = ref("");
const busy = ref(false);

// Same presence rule as the sidebar and the avatar dot: MONITOR's answer, else online if we can see them.
const people = computed(() =>
	(net.value?.config?.notify || [])
		.map((n) => {
			const u = getUser(netId, n);
			return { nick: u?.nick || n, saved: n, online: u ? u.online !== false : undefined };
		})
		.sort((a, b) => (b.online === true) - (a.online === true) || a.nick.localeCompare(b.nick, undefined, { sensitivity: "base" })),
);
const onlineCount = computed(() => people.value.filter((p) => p.online).length);
const needsLogin = computed(() => !!state.guest && !net.value?.account);

async function add() {
	const n = nick.value.trim();
	if (!n || busy.value) return;
	busy.value = true;
	error.value = "";
	const r = await request({ t: "notify-add", netId, nick: n });
	busy.value = false;
	if (r?.ok) nick.value = "";
	else error.value = r?.error || t("Couldn't add that nick");
	nextTick(() => input.value?.focus());
}

async function remove(p) {
	error.value = "";
	const r = await request({ t: "notify-remove", netId, nick: p.saved });
	if (!r?.ok) error.value = r?.error || t("Couldn't remove that nick");
}

function message(p) {
	const existing = Object.values(state.buffers).find((b) => b.netId === netId && b.type === "query" && b.name.toLowerCase() === p.nick.toLowerCase());
	if (existing) setActive(existing.id);
	else {
		const server = Object.values(state.buffers).find((b) => b.netId === netId && b.type === "server");
		if (server) send({ t: "send", netId, bufId: server.id, text: "/query " + p.nick });
	}
	closeModal();
}

onMounted(() => input.value?.focus());
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal" style="width: min(460px, 100%)">
			<div class="modal-head">
				<Icon name="bell" />
				<h2>{{ $t("Notify list") }}<template v-if="net"> — {{ net.name }}</template></h2>
				<button type="button" class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<p v-if="needsLogin" class="hint">{{ $t("Log in to your registered nickname to keep a notify list (its password when joining, or") }} <code>/msg NickServ IDENTIFY &lt;password&gt;</code>{{ $t("). It's then kept for that account.") }}</p>
				<template v-else>
					<p class="hint" style="margin-top: 0">{{ $t("You're told when someone on this list comes online (with a notification) or goes offline.") }}</p>
					<p v-if="net && !net.features?.monitor" class="hint" style="color: var(--warning)">{{ $t("This server doesn't support MONITOR, so Orivel can't watch for anyone here.") }}</p>
					<form class="row" style="gap: 0.5em; margin: 0.8em 0 0.4em" @submit.prevent="add">
						<input ref="input" v-model="nick" class="input" style="flex: 1" :placeholder="$t('Nickname')" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" maxlength="64" @input="error = ''" />
						<button class="btn primary" :disabled="busy || !nick.trim()">{{ $t("Add") }}</button>
					</form>
					<p v-if="error" class="hint" style="color: var(--danger); margin: 0 0 0.6em">{{ error }}</p>
					<div v-if="people.length" class="faint" style="font-size: 0.85em; margin: 0.6em 0 0.3em">{{ $t("{online} of {total} online", { online: onlineCount, total: people.length }) }}</div>
					<p v-else class="muted" style="margin-top: 1em">{{ $t("Nobody yet. Add a nick above, or right-click someone → Add to notify list.") }}</p>
					<div class="notify-rows">
						<div v-for="p in people" :key="p.saved" class="buf-item notify-item" :class="{ offline: !p.online }" :title="p.online ? $t('Message {nick}', { nick: p.nick }) : $t('{nick} is offline — message them anyway', { nick: p.nick })" @click="message(p)">
							<Avatar :nick="p.nick" :user="getUser(netId, p.nick)" :size="24" presence />
							<span class="name" style="flex: 1">{{ p.nick }}</span>
							<span class="faint" style="font-size: 0.8em">{{ p.online ? "online" : p.online === false ? "offline" : "" }}</span>
							<button class="icon-btn" :title="$t('Remove {nick}', { nick: p.nick })" @click.stop="remove(p)"><Icon name="x" :size="14" /></button>
						</div>
					</div>
				</template>
			</div>
			<div class="modal-foot">
				<button type="button" class="btn" @click="closeModal">{{ $t("Done") }}</button>
			</div>
		</div>
	</div>
</template>

<style scoped>
.notify-rows { max-height: min(50vh, 420px); overflow-y: auto; }
.notify-rows .buf-item { opacity: 1; }
.notify-rows .buf-item.offline .name { opacity: 0.55; }
</style>
