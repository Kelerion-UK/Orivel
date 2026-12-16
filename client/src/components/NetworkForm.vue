<script setup>
import { t } from "../lib/i18n.js";
import { computed, reactive, ref } from "vue";
import { state, send, request, closeModal, setActive } from "../store.js";
import Icon from "./Icon.vue";

const arg = state.ui.modalArg || {};
const existing = computed(() => (arg.netId ? state.networks[arg.netId] : null));
const c = existing.value?.config || {};
const d = arg.preset || state.server.defaultNetwork || {}; // preset: from an irc:// link
const locked = state.server.lockNetwork;

const form = reactive({
	name: c.name ?? d.name ?? "",
	host: c.host ?? d.host ?? "",
	port: c.port ?? d.port ?? 6697,
	tls: c.tls ?? d.tls ?? true,
	servers: (c.servers || []).map((x) => x.host + (x.port ? ":" + (x.tls === false || x.port === 6667 ? "" : x.tls ? "+" : "") + x.port : "")).join(", "),
	rejectUnauthorized: c.rejectUnauthorized ?? true,
	password: "",
	nick: c.nick ?? "",
	username: c.username ?? "",
	realname: c.realname ?? "",
	saslMech: c.sasl?.mechanism || "AUTO",
	saslAccount: c.sasl?.account || "",
	saslPassword: "",
	autojoin: (c.autojoin ?? d.autojoin ?? []).join(", "),
	commands: (c.commands || []).join("\n"),
	autoconnect: c.autoconnect ?? true,
	keepNick: c.keepNick !== false,
	rejoinOnKick: c.rejoinOnKick === true,
	orivelSignals: c.orivelSignals ?? false,
	ipLookupUrl: c.ipLookupUrl ?? "https://ipinfo.io/{ip}",
	cert: "",
	key: "",
	logFolder: c.logFolder || "",
});
const advanced = ref(false);
// Renaming or editing autojoin/commands doesn't need a reconnect.
const needsReconnect = computed(() => {
	if (!existing.value) return true;
	return (
		form.host !== (c.host ?? "") || Number(form.port) !== c.port || form.tls !== c.tls || form.rejectUnauthorized !== (c.rejectUnauthorized ?? true) ||
		form.nick.trim() !== (c.nick ?? "") || form.username.trim() !== (c.username ?? "") || form.realname !== (c.realname ?? "") ||
		form.saslMech !== (c.sasl?.mechanism || "AUTO") || form.saslAccount.trim() !== (c.sasl?.account || "") ||
		!!form.saslPassword || !!form.password || !!(form.cert && form.key)
	);
});
const busy = ref(false);
const showPw = ref(false);

function preset(p) {
	Object.assign(form, { name: p.name, host: p.host, port: p.port, tls: p.tls });
}

async function save() {
	busy.value = true;
	const config = {
		name: form.name.trim() || form.host,
		host: form.host,
		port: Number(form.port),
		tls: form.tls,
		servers: form.servers.split(/[\s,]+/).filter(Boolean),
		rejectUnauthorized: form.rejectUnauthorized,
		nick: form.nick.trim(),
		username: form.username.trim(),
		realname: form.realname,
		autojoin: form.autojoin.split(/[\s,]+/).filter(Boolean),
		commands: form.commands.split("\n").map((s) => s.trim()).filter(Boolean),
		autoconnect: form.autoconnect,
		keepNick: form.keepNick,
		rejoinOnKick: form.rejoinOnKick,
		orivelSignals: form.orivelSignals,
		ipLookupUrl: form.ipLookupUrl.trim(),
		sasl: { mechanism: form.saslMech, account: form.saslAccount.trim(), password: form.saslPassword || undefined },
	};
	if (form.password) config.password = form.password;
	if (form.cert && form.key) config.clientCert = { cert: form.cert, key: form.key };
	if (existing.value && form.logFolder.trim() && form.logFolder.trim() !== (c.logFolder || "")) config.logFolder = form.logFolder.trim();
	if (existing.value) {
		send({ t: "network-edit", netId: existing.value.id, config, reconnect: true });
		closeModal();
	} else {
		if (!config.nick) config.nick = "orivel" + Math.floor(Math.random() * 1000);
		const r = await request({ t: "network-add", config });
		closeModal();
		if (r?.netId) {
			const sv = Object.values(state.buffers).find((b) => b.netId === r.netId && b.type === "server");
			if (sv) setActive(sv.id);
		}
	}
	busy.value = false;
}

function remove() {
	if (!confirm(t("Remove {name} and delete its logs?", { name: existing.value.name }))) return;
	send({ t: "network-remove", netId: existing.value.id });
	closeModal();
}
const IP_SITES = [
	{ label: "ipinfo.io", url: "https://ipinfo.io/{ip}" },
	{ label: "AbuseIPDB", url: "https://www.abuseipdb.com/check/{ip}" },
	{ label: "Shodan", url: "https://www.shodan.io/host/{ip}" },
];
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<form class="modal" @submit.prevent="save">
			<div class="modal-head">
				<Icon name="globe" />
				<h2>{{ existing ? $t("Edit {name}", { name: existing.name }) : arg.first ? $t("Connect to your first network") : $t("Add a network") }}</h2>
				<button type="button" class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<div v-if="!existing && state.server.presets?.length" class="field">
					<label>{{ $t("Quick start") }}</label>
					<div class="row" style="flex-wrap: wrap; gap: 0.4em">
						<button v-for="p in state.server.presets" :key="p.host" type="button" class="btn sm" :class="{ primary: form.host === p.host }" @click="preset(p)">{{ p.name }}</button>
					</div>
				</div>
				<h3 class="settings-h">{{ $t("Connection") }}</h3>
				<div class="field">
					<label>{{ $t("Name") }}</label>
					<input v-model="form.name" class="input" :placeholder="$t('Shown in the sidebar, e.g. Libera or Work')" maxlength="64" :autofocus="!!existing" />
				</div>
				<template v-if="!locked">
					<div class="row">
						<div class="field grow"><label>{{ $t("Server") }}</label><input v-model="form.host" class="input" autocapitalize="none" autocorrect="off" spellcheck="false" :placeholder="$t('irc.example.net')" required /></div>
						<div class="field" style="width: 100px"><label>{{ $t("Port") }}</label><input v-model="form.port" class="input" type="number" min="1" max="65535" /></div>
					</div>
					<label class="row" style="margin-bottom: 0.9em"><input v-model="form.tls" type="checkbox" class="switch" /> {{ $t("Use TLS (recommended)") }}</label>
				</template>
				<label class="row" style="margin-bottom: 0.6em"><input v-model="form.autoconnect" type="checkbox" class="switch" /> {{ $t("Connect automatically") }}</label>
				<h3 class="settings-h">{{ $t("You") }}</h3>
				<div class="row">
					<div class="field grow"><label>{{ $t("Nickname") }}</label><input v-model="form.nick" class="input" autocapitalize="none" autocorrect="off" spellcheck="false" :placeholder="'orivel' + 123" autocomplete="off" /></div>
					<div class="field grow"><label>{{ $t("Real name") }}</label><input v-model="form.realname" class="input" :placeholder="$t('Orivel IRC user')" /></div>
				</div>
				<div class="field"><label>{{ $t("Channels to join") }}</label><input v-model="form.autojoin" class="input" autocapitalize="none" autocorrect="off" spellcheck="false" :placeholder="$t('#orivel, #ircv3')" /></div>

				<h3 class="settings-h">{{ $t("Sign-in") }}</h3>
				<div class="row">
					<div class="field grow"><label>{{ $t("Account") }}</label><input v-model="form.saslAccount" class="input" autocomplete="off" :placeholder="$t('Leave empty to skip')" /></div>
					<div class="field grow">
						<label>{{ $t("Password") }} {{ c.sasl?.hasPassword ? $t("(saved)") : "" }}</label>
						<div class="row" style="gap: 0.3em">
							<input v-model="form.saslPassword" class="input" :type="showPw ? 'text' : 'password'" autocomplete="new-password" :placeholder="c.sasl?.hasPassword ? '••••••••' : ''" />
							<button type="button" class="icon-btn" @click="showPw = !showPw"><Icon :name="showPw ? 'eye-off' : 'eye'" /></button>
						</div>
					</div>
				</div>
				<div class="field">
					<label>{{ $t("Mechanism") }}</label>
					<div class="seg">
						<button v-for="m in ['AUTO', 'SCRAM-SHA-256', 'PLAIN', 'EXTERNAL']" :key="m" type="button" :class="{ on: form.saslMech === m }" @click="form.saslMech = m">{{ m === "AUTO" ? $t("Automatic") : m }}</button>
					</div>
					<span class="hint">{{ $t("Automatic picks SCRAM-SHA-256 when offered, then PLAIN. EXTERNAL uses a client certificate (CertFP).") }}</span>
				</div>

				<div class="field"><label>{{ $t("Commands on connect") }}</label><textarea v-model="form.commands" class="textarea" placeholder="/msg NickServ identify …&#10;/mode +x"></textarea></div>
				<h3 class="settings-h">{{ $t("Behaviour") }}</h3>
				<label class="row" style="margin-bottom: 0.6em"><input v-model="form.keepNick" type="checkbox" class="switch" /> {{ $t("Take my nickname back when it's free") }}</label>
				<label class="row" style="margin-bottom: 0.6em"><input v-model="form.rejoinOnKick" type="checkbox" class="switch" /> {{ $t("Rejoin a channel after being kicked") }}</label>
				<p class="hint">{{ $t("Ignored people are listed in Settings → Privacy.") }}</p>
				<button type="button" class="btn ghost sm" @click="advanced = !advanced">{{ advanced ? $t("Hide advanced options") : $t("Show advanced options") }}</button>
				<template v-if="advanced">
					<template v-if="!locked">
					<div class="field">
						<label>{{ $t("Fallback servers") }}</label>
						<input v-model="form.servers" class="input" :placeholder="$t('irc2.example.net, irc3.example.net:6697')" autocapitalize="none" autocorrect="off" spellcheck="false" />
						<div class="hint">{{ $t("If the server above goes down (or restarts), Orivel reconnects to the next one in about two seconds. Same port and TLS as above unless you add") }} <code>:port</code>.</div>
					</div>
					</template>
					<div class="row">
						<div class="field grow"><label>{{ $t("Username (ident)") }}</label><input v-model="form.username" class="input" autocapitalize="none" autocorrect="off" spellcheck="false" /></div>
						<div class="field grow"><label>{{ $t("Server password") }} {{ c.hasPassword ? $t("(saved)") : "" }}</label><input v-model="form.password" class="input" type="password" autocomplete="new-password" /></div>
					</div>
					<div class="field">
						<label>{{ $t("Client certificate (PEM)") }} {{ c.hasClientCert ? $t("— a certificate is saved") : "" }}</label>
						<textarea v-model="form.cert" class="textarea" :placeholder="$t('-----BEGIN CERTIFICATE-----')"></textarea>
						<textarea v-model="form.key" class="textarea" :placeholder="$t('-----BEGIN PRIVATE KEY-----')"></textarea>
					</div>
					<div class="field">
						<label>{{ $t("IP address lookups (when you're an IRC operator)") }}</label>
						<input v-model="form.ipLookupUrl" class="input" :placeholder="$t('off')" autocapitalize="none" autocorrect="off" spellcheck="false" />
						<div class="row" style="gap: 0.4em; margin-top: 0.35em; flex-wrap: wrap">
							<button v-for="site in IP_SITES" :key="site.label" type="button" class="btn sm" @click="form.ipLookupUrl = site.url">{{ site.label }}</button>
							<button type="button" class="btn sm ghost" @click="form.ipLookupUrl = ''">{{ $t("Off") }}</button>
						</div>
						<span class="hint">{{ $t("IPs in server notices and messages become links, e.g. nick!account@") }}<u>172.115.93.47</u>{{ $t(". {ip} is replaced by the address.") }}</span>
					</div>
					<div v-if="existing" class="field">
						<label>{{ $t("Text log folder") }}</label>
						<input v-model="form.logFolder" class="input" :placeholder="c.logFolder ? '' : $t('chosen automatically on the first message')" />
						<span class="hint">{{ $t("Fixed once chosen — renaming the network doesn't change it. Changing it here moves the existing folder.") }}</span>
					</div>
					<label class="row" style="margin-bottom: 0.2em"><input v-model="form.orivelSignals" type="checkbox" class="switch" /> {{ $t("Also send deletions to Orivel users on other installations") }}</label>
					<span class="hint" style="display: block; margin: 0 0 0.7em">{{ $t("“Delete for Orivel users” always works for everyone on this Orivel server. This also tells other Orivel servers, over IRC — on servers that strip custom tags it's a small CTCP that other IRC apps may show as “CTCP ORIVEL”.") }}</span>
					<label v-if="!locked" class="row"><input v-model="form.rejectUnauthorized" type="checkbox" class="switch" /> {{ $t("Verify TLS certificate") }}</label>
				</template>
			</div>
			<div class="modal-foot">
				<button v-if="existing" type="button" class="btn danger" style="margin-right: auto" @click="remove">{{ $t("Remove network") }}</button>
				<button type="button" class="btn" @click="closeModal">{{ $t("Cancel") }}</button>
				<button class="btn primary" :disabled="busy">{{ existing ? (needsReconnect ? $t("Save & reconnect") : $t("Save")) : $t("Connect") }}</button>
			</div>
		</form>
	</div>
</template>
