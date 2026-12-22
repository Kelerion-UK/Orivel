<script setup>
// Manage friends on one network: ask, answer, remove, block, and the two settings.
// Everything goes through the network's services (server/friends.js); what they say is shown as it is.
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { state, closeModal, getUser, isTouchDevice, openQuery, savePrefs } from "../store.js";
import { t } from "../lib/i18n.js";
import { change } from "../lib/friends.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";

const netId = state.ui.modalArg?.netId;
const net = computed(() => state.networks[netId]);
const data = computed(() => net.value?.addons?.friends || null);
const input = ref(null);
const nick = ref("");
const result = ref(null); // { ok, text }
const busy = ref(false);
const asking = ref(null); // { cmd, who }: that person's row asks whether to go ahead

const rank = { on: 0, away: 1, off: 2 };
const stateText = (p) => {
	const other = p.nick !== p.name ? { nick: p.nick } : null;
	if (p.state === "on") return other ? t("online as {nick}", other) : t("online");
	if (p.state === "away") return other ? t("away as {nick}", other) : t("away");
	return t("offline");
};
const people = computed(() => [...(data.value?.friends || [])].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })));
const online = computed(() => people.value.filter((p) => p.state !== "off").length);

async function run(cmd, arg) {
	if (busy.value) return;
	busy.value = true;
	asking.value = null;
	result.value = null;
	const r = await change(netId, cmd, arg);
	busy.value = false;
	result.value = { ok: r.ok, text: r.text || r.error || "" };
	return r;
}
async function add() {
	const n = nick.value.trim();
	if (!n) return;
	const r = await run("ADD", n);
	if (/^(Request sent|You and .* are now friends)/.test(r?.text || "")) nick.value = "";
	nextTick(() => input.value?.focus());
}
// Removing and blocking can't be undone by yourself (they'd have to agree again), so the row asks first
const asks = (who, ...cmds) => asking.value?.who === who && cmds.includes(asking.value.cmd);
const ask = (cmd, who) => (asking.value = { cmd, who });
function message(p) {
	closeModal();
	openQuery(netId, p.nick);
}
const day = (at) => (at ? new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
// The server stopped offering it, or you were logged out: nothing left to manage
watch(data, (d) => !d && closeModal());
onMounted(() => !isTouchDevice() && input.value?.focus());
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal" style="width: min(500px, 100%)">
			<div class="modal-head">
				<Icon name="users" />
				<h2>{{ $t("Friends") }}<template v-if="net"> — {{ net.name }}</template></h2>
				<button type="button" class="icon-btn" :title="$t('Close')" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div v-if="data" class="modal-body">
				<p class="hint" style="margin-top: 0">{{ $t("You can both see when the other is around, once they've agreed. You both need a registered nickname.") }}</p>
				<form class="row" style="flex-wrap: wrap; gap: 0.5em; margin: 0.8em 0 0.4em" @submit.prevent="add">
					<input ref="input" v-model="nick" class="input" style="flex: 1 1 9em; min-width: 0" :placeholder="$t('Nickname')" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" maxlength="50" @input="result = null" />
					<button class="btn primary" :disabled="busy || !nick.trim()">{{ $t("Ask to be friends") }}</button>
				</form>
				<p v-if="result?.text" class="hint fr-result" role="status" :style="{ color: result.ok ? 'var(--text)' : 'var(--danger)' }">{{ result.text }}</p>

				<div class="fr-rows">
					<template v-if="data.in.length">
						<h3>{{ $t("Waiting for your answer") }}</h3>
						<div v-for="r in data.in" :key="'i' + r.name" class="fr-row">
							<Avatar :nick="r.name" :user="getUser(netId, r.name)" :size="24" />
							<template v-if="asks(r.name, 'BLOCK')">
								<span class="name ask">{{ $t("Block {nick}?", { nick: r.name }) }}</span>
								<button class="btn sm danger" :disabled="busy" @click="run('BLOCK', r.name)">{{ $t("Yes, block") }}</button>
								<button class="btn sm" @click="asking = null">{{ $t("No") }}</button>
							</template>
							<template v-else>
								<span class="name">{{ r.name }} <span class="faint">{{ day(r.at) }}</span></span>
								<button class="btn sm primary" :disabled="busy" @click="run('ACCEPT', r.name)">{{ $t("Accept") }}</button>
								<button class="btn sm" :disabled="busy" :title="$t('They aren\'t told')" @click="run('DECLINE', r.name)">{{ $t("Decline") }}</button>
								<button class="btn sm ghost" :disabled="busy" :title="$t('Stop them asking again. They aren\'t told')" @click="ask('BLOCK', r.name)">{{ $t("Block") }}</button>
							</template>
						</div>
					</template>

					<h3 v-if="people.length">{{ $t("Your friends · {online}/{total} online", { online, total: people.length }) }}</h3>
					<p v-else class="muted" style="margin-top: 1em">{{ $t("No friends yet. Type a nickname above, or right-click someone → Ask to be friends.") }}</p>
					<div v-for="p in people" :key="'f' + p.name" class="fr-row" :class="{ off: p.state === 'off' }">
						<Avatar :nick="p.nick" :user="{ ...(getUser(netId, p.nick) || { nick: p.nick }), online: p.state !== 'off', away: p.state === 'away' }" :size="24" presence />
						<template v-if="asks(p.name, 'REMOVE', 'BLOCK')">
							<span class="name ask">{{ asking.cmd === "BLOCK" ? $t("Remove and block {nick}?", { nick: p.name }) : $t("Remove {nick}?", { nick: p.name }) }}</span>
							<button class="btn sm danger" :disabled="busy" @click="run(asking.cmd, p.name)">{{ asking.cmd === "BLOCK" ? $t("Yes, block") : $t("Yes, remove") }}</button>
							<button class="btn sm" @click="asking = null">{{ $t("No") }}</button>
						</template>
						<template v-else>
							<span class="name">{{ p.name }} <span class="faint">{{ stateText(p) }}</span></span>
							<button class="btn sm" @click="message(p)">{{ $t("Message") }}</button>
							<button class="btn sm ghost" :disabled="busy" :title="$t('Stop being friends. They aren\'t told')" @click="ask('REMOVE', p.name)">{{ $t("Remove") }}</button>
							<button class="btn sm ghost" :disabled="busy" :title="$t('Remove them and stop them asking again. They aren\'t told')" @click="ask('BLOCK', p.name)">{{ $t("Block") }}</button>
						</template>
					</div>

					<template v-if="data.out.length">
						<h3>{{ $t("Asked, not answered yet") }}</h3>
						<div v-for="r in data.out" :key="'o' + r.name" class="fr-row">
							<Avatar :nick="r.name" :user="getUser(netId, r.name)" :size="24" />
							<span class="name">{{ r.name }} <span class="faint">{{ day(r.at) }}</span></span>
							<button class="btn sm" :disabled="busy" @click="run('CANCEL', r.name)">{{ $t("Take back") }}</button>
						</div>
					</template>

					<template v-if="data.blocked.length">
						<h3>{{ $t("Blocked") }}</h3>
						<div v-for="b in data.blocked" :key="'b' + b" class="fr-row">
							<span class="name">{{ b }}</span>
							<button class="btn sm" :disabled="busy" @click="run('UNBLOCK', b)">{{ $t("Unblock") }}</button>
						</div>
					</template>
				</div>

				<h3>{{ $t("Settings") }}</h3>
				<label class="fr-set">
					<span>{{ $t("When a friend comes online") }}</span>
					<select class="input" :value="data.alerts" :disabled="busy" @change="run('ALERTS', $event.target.value)">
						<option value="message">{{ $t("Send me a private message") }}</option>
						<option value="notice">{{ $t("Send me a notice") }}</option>
						<option value="off">{{ $t("Don't tell me") }}</option>
					</select>
				</label>
				<label class="fr-set">
					<span>{{ $t("Show a brief pop-up when a friend comes online") }}</span>
					<input v-model="state.prefs.friendPopup" type="checkbox" @change="savePrefs" />
				</label>
				<label class="fr-set">
					<span>{{ $t("Look offline to my friends") }} <span class="faint">{{ $t("(this list only: channels and /whois don't change)") }}</span></span>
					<input type="checkbox" :checked="data.hide" :disabled="busy" @change="run('HIDE', $event.target.checked ? 'on' : 'off')" />
				</label>
			</div>
			<div class="modal-foot">
				<button type="button" class="btn" @click="closeModal">{{ $t("Done") }}</button>
			</div>
		</div>
	</div>
</template>

<style scoped>
h3 { font-size: 0.85em; margin: 1.1em 0 0.35em; color: var(--text-muted); }
.fr-result { margin: 0 0 0.4em; }
.fr-row { display: flex; align-items: center; gap: 0.45em; padding: 0.3em 0; }
.fr-row .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fr-row .btn { flex: none; }
.fr-row.off .name:not(.ask) { opacity: 0.6; }
.fr-row .ask { font-weight: 650; }
.fr-set { display: flex; align-items: center; justify-content: space-between; gap: 0.8em; padding: 0.35em 0; }
.fr-set select { width: auto; max-width: 60%; }
@media (max-width: 480px) { .fr-row { flex-wrap: wrap; } .fr-row .name { flex-basis: calc(100% - 40px); } .fr-set { flex-wrap: wrap; } }
</style>
