<script setup>
// A /whois result laid out like The Lounge: a heading, then one labelled row per item.
// Shows whatever the server sent — IRC operators get more (real host/IP, modes, certificate,
// country, secret channels…), and anything unrecognised is still shown as sent.
import { computed } from "vue";
import { state, setActive, openUserMenu, getUser } from "../store.js";
import { fold } from "../lib/format.js";
import { formatDuration, formatFull } from "../lib/time.js";
import Avatar from "./Avatar.vue";
import RichText from "./RichText.vue";
import { addonWhois } from "../lib/addons.js";

const props = defineProps({ w: Object, netId: String, time: Number });
const extras = addonWhois();
const w = computed(() => props.w || {});

// "#a @#b ?#secret !#pub" → [{ prefix, name, secret, hidden }]. Both marks mean only an operator sees it here
// (UnrealIRCd src/modules/whois.c): "?" a secret or private channel, "!" a public channel that WHOIS hides
// because the user has mode +p (or is a service bot)
const channels = computed(() =>
	String(w.value.channels || "")
		.split(/\s+/)
		.filter(Boolean)
		.map((c) => {
			const m = /^([~&@%+!?*]*)([#&!+].*)$/.exec(c) || ["", "", c];
			let prefix = m[1];
			let name = m[2];
			// "&" can be a prefix (admin) or a local channel's first character
			if (prefix.endsWith("&") && !name.startsWith("#")) {
				prefix = prefix.slice(0, -1);
				name = "&" + name;
			}
			return { prefix: prefix.replace(/[?!]/g, ""), name, secret: prefix.includes("?"), hidden: !prefix.includes("?") && prefix.includes("!") };
		}),
);
const signonAgo = computed(() => (w.value.signon ? formatDuration(((props.time || Date.now()) - w.value.signon) / 1000) : null));
const meta = computed(() => Object.entries(w.value.meta || {}).filter(([k, v]) => v && k !== "avatar"));
// Pass on what this card knows, so actions work even for someone in none of our channels.
const userMenu = (e) => {
	const from = String(w.value.connectingFrom || "").split(/\s+/);
	const ip = from.find((x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(x) || (/^[0-9a-f:]+$/i.test(x) && x.includes(":")));
	const real = (from.find((x) => x.includes("@")) || "").split("@")[1];
	openUserMenu(e, props.netId, w.value.nick, undefined, null, { nick: w.value.nick, user: w.value.user, host: w.value.host, account: w.value.account, ip, realHost: real && real !== "*" ? real : undefined });
};
</script>

<template>
	<div class="whois-card">
		<div class="wc-head" :title="$t('Right-click for {nick}\'s options', { nick: w.nick })" @contextmenu.prevent="userMenu">
			<Avatar :nick="w.nick" :src="w.avatar || null" :user="getUser(netId, w.nick)" :size="40" zoom />
			<div class="wc-title">
				<b class="wc-nick">{{ w.nick }}</b>
				<span v-if="w.user" class="wc-mask">{{ w.user }}@{{ w.host }}</span>
			</div>
			<div class="wc-badges">
				<span v-if="w.whowas" class="wc-badge away" :title="$t('WHOWAS: how they were when they last used this nick')">{{ $t("Gone") }}</span>
				<span v-if="w.operator" class="wc-badge oper" :title="w.operator">{{ $t("IRC operator") }}</span>
				<span v-if="w.bot" class="wc-badge" :title="w.bot">{{ $t("Bot") }}</span>
				<span v-if="w.away" class="wc-badge away">{{ $t("Away") }}</span>
				<span v-if="w.secure" class="wc-badge ok" :title="w.secureInfo || $t('Connected with TLS')">{{ $t("Secure") }}</span>
				<span v-if="w.irccloud" class="wc-badge">{{ $t("IRCCloud") }}</span>
			</div>
		</div>
		<dl class="wc-rows">
			<template v-if="w.realname"><dt>{{ $t("Real name") }}</dt><dd><RichText :text="w.realname" :net-id="netId" /></dd></template>
			<template v-if="w.whowas">
				<dt>{{ $t("Status") }}</dt>
				<dd>{{ $t("Not online") }}</dd>
				<template v-if="w.account"><dt>{{ $t("Was logged in as") }}</dt><dd>{{ w.account }}</dd></template>
			</template>
			<template v-else-if="w.account || w.registered">
				<dt>{{ $t("Account") }}</dt>
				<dd>{{ w.account ? $t("Logged in as {account}", { account: w.account }) : "" }}{{ w.account && w.registered ? " · " : "" }}{{ w.registered ? $t("Registered nick") : "" }}</dd>
			</template>
			<template v-if="w.away"><dt>{{ $t("Away") }}</dt><dd><RichText :text="w.away" :net-id="netId" /></dd></template>
			<template v-if="channels.length">
				<dt>{{ $t("Channels") }}</dt>
				<dd class="wc-chans">
					<!-- plain text, so the list can be selected and copied -->
					<template v-for="c in channels" :key="c.name"><span class="wc-chan" :class="{ secret: c.secret, hidden: c.hidden }" :title="c.secret ? $t('Secret or private channel — you can see it because you are an IRC operator') : c.hidden ? $t('Public channel, but this user hides their channels (user mode +p) — you can see it because you are an IRC operator') : null"><span v-if="c.prefix" class="wc-pfx">{{ c.prefix }}</span>{{ c.name }}</span>{{ " " }}</template>
				</dd>
			</template>
			<template v-if="w.server"><dt>{{ $t("Server") }}</dt><dd>{{ w.server }}<span v-if="w.serverInfo" class="faint"> — {{ w.serverInfo }}</span></dd></template>
			<template v-if="w.signoff"><dt>{{ $t("Left") }}</dt><dd>{{ w.signoff }}</dd></template>
			<template v-if="w.signon"><dt>{{ $t("Connected") }}</dt><dd>{{ formatFull(w.signon) }} <span class="faint">({{ $t("{duration} ago", { duration: signonAgo }) }})</span></dd></template>
			<template v-if="w.idle != null"><dt>{{ $t("Idle") }}</dt><dd>{{ formatDuration(w.idle) }}</dd></template>
			<template v-if="w.operator"><dt>{{ $t("Operator") }}</dt><dd>{{ w.operator }}</dd></template>
			<template v-for="(x, i) in w.extra || []" :key="'x' + i"><dt>{{ i === 0 ? $t("Also") : "" }}</dt><dd><RichText :text="x" :net-id="netId" /></dd></template>
			<!-- What IRC operators see -->
			<template v-if="w.connectingFrom"><dt>{{ w.whowas ? $t("Was connecting from") : $t("Real host") }}</dt><dd class="mono"><RichText :text="w.connectingFrom" :net-id="netId" /></dd></template>
			<template v-if="w.actually"><dt>{{ $t("Actually") }}</dt><dd class="mono"><RichText :text="w.actually" :net-id="netId" /></dd></template>
			<template v-if="w.country"><dt>{{ $t("Country") }}</dt><dd>{{ w.country }}</dd></template>
			<template v-if="w.asn"><dt>{{ $t("Network") }}</dt><dd>{{ w.asn }}</dd></template>
			<template v-if="w.modes"><dt>{{ $t("User modes") }}</dt><dd class="mono">{{ w.modes }}</dd></template>
			<template v-if="w.secureInfo"><dt>{{ $t("Connection") }}</dt><dd>{{ w.secureInfo }}</dd></template>
			<template v-if="w.certfp"><dt>{{ $t("Certificate") }}</dt><dd class="mono wc-fp">{{ w.certfp }}</dd></template>
			<template v-for="([k, v], i) in meta" :key="'m' + k"><dt>{{ k }}</dt><dd><RichText :text="String(v)" :net-id="netId" /></dd></template>
			<template v-for="(x, i) in w.other || []" :key="'o' + i"><dt>{{ i === 0 ? $t("More") : "" }}</dt><dd><RichText :text="x" :net-id="netId" /></dd></template>
			<component :is="c" v-for="(c, i) in extras" :key="'a' + i" :net-id="netId" :nick="w.nick" :time="time" />
		</dl>
	</div>
</template>
