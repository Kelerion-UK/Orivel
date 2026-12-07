<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { state, getUser, send, openQuery, activeBuffer, hoverCardKeep, hoverCardLeave } from "../store.js";
import { fold, nickColor, nickStyle } from "../lib/format.js";
import { relative } from "../lib/time.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";

const card = computed(() => state.ui.userCard);
const user = computed(() => getUser(card.value.netId, card.value.nick) || { nick: card.value.nick, meta: {} });
const whois = computed(() => state.whois[card.value.netId + "/" + fold(card.value.nick)]);
const net = computed(() => state.networks[card.value.netId]);
const isMe = computed(() => fold(net.value?.nick) === fold(card.value.nick));
const el = ref(null);
const pos = ref({ left: 0, top: 0 });

const meta = computed(() => ({ ...(user.value.meta || {}), ...(whois.value?.meta || {}) }));
const avatarUrl = computed(() => user.value.avatar || whois.value?.avatar || null);
const banner = computed(() => {
	const c = meta.value.color;
	const h = Math.abs([...card.value.nick.toLowerCase()].reduce((a, ch) => (Math.imul(31, a) + ch.charCodeAt(0)) | 0, 0)) % 360;
	return /^#[0-9a-f]{3,8}$/i.test(c || "") ? c : `linear-gradient(120deg, hsl(${h} 60% 45%), hsl(${(h + 50) % 360} 60% 35%))`;
});
const extraMeta = computed(() =>
	Object.entries(meta.value).filter(([k, v]) => v && !["avatar", "display-name", "color", "status", "pronouns"].includes(k)),
);
const source = computed(() => {
	if (user.value.avatarSource === "orivel") return /* i18n */ "Their Orivel profile";
	if (meta.value.avatar) return /* i18n */ "IRCv3 metadata";
	if (user.value.avatarSource === "irccloud" || whois.value?.irccloud) return /* i18n */ "IRCCloud public avatar";
	return null;
});

function close(e) {
	if (el.value && !el.value.contains(e.target)) state.ui.userCard = null;
}
onMounted(() => {
	requestWhois();
	const w = 320;
	pos.value = { left: Math.max(8, Math.min(card.value.x, innerWidth - w - 8)), top: card.value.y };
	place();
	// The card grows when WHOIS details arrive — keep it fully on screen as it does.
	ro = new ResizeObserver(place);
	ro.observe(el.value);
	window.addEventListener("resize", place);
	setTimeout(() => window.addEventListener("mousedown", close), 0);
});
onBeforeUnmount(() => {
	window.removeEventListener("mousedown", close);
	window.removeEventListener("resize", place);
	ro?.disconnect();
});

let ro;
/** WHOIS for fresh details, but not again for someone looked at in the last few minutes. */
function requestWhois() {
	const w = whois.value;
	if (w?.fetchedAt && Date.now() - w.fetchedAt < 3 * 60_000) return;
	send({ t: "whois", netId: card.value.netId, nick: card.value.nick });
}
// Hovering down the member list reuses the same card for the next person.
watch(
	() => card.value && card.value.netId + "/" + card.value.nick,
	() => {
		if (!card.value) return;
		avatarFailed.value = false;
		requestWhois();
		place();
	},
);
/** Open at the click, but shift up (or cap the height) so the whole card stays visible. */
function place() {
	if (!el.value) return;
	const h = el.value.offsetHeight;
	const margin = 8;
	const wanted = card.value.y;
	pos.value = {
		left: Math.max(margin, Math.min(card.value.x, innerWidth - el.value.offsetWidth - margin)),
		top: Math.max(margin, Math.min(wanted, innerHeight - h - margin)),
	};
}

/** Show the avatar full-size (only when there is a real image, not generated initials). */
const avatarFailed = ref(false);
function zoomAvatar() {
	if (avatarUrl.value && !avatarFailed.value && state.prefs.showAvatars !== false) {
		state.ui.lightboxAvatar = true;
		state.ui.lightbox = avatarUrl.value;
	}
}

function message() {
	openQuery(card.value.netId, card.value.nick);
	state.ui.userCard = null;
}
function command(cmd) {
	const b = activeBuffer.value;
	send({ t: "send", netId: card.value.netId, bufId: b?.netId === card.value.netId ? b.id : null, text: cmd });
	state.ui.userCard = null;
}
function mention() {
	const ta = document.querySelector(".composer textarea");
	if (ta) {
		ta.value = (ta.value ? ta.value + " " : "") + card.value.nick + (ta.value ? " " : ": ");
		ta.dispatchEvent(new Event("input"));
		ta.focus();
	}
	state.ui.userCard = null;
}
function moreActions(e) {
	const c = card.value;
	const r = e.currentTarget.getBoundingClientRect();
	state.ui.userCard = null;
	state.ui.userMenu = { netId: c.netId, nick: c.nick, bufId: activeBuffer.value?.id, x: r.left, y: r.bottom + 4 };
}
const isOp = computed(() => {
	const b = activeBuffer.value;
	return b?.type === "channel" && /[qaoh]/.test(state.members[b.id]?.[fold(net.value?.nick)] || "");
});
</script>

<template>
	<div ref="el" class="popover" @mouseenter="card.hover && hoverCardKeep()" @mouseleave="card.hover && hoverCardLeave()" :style="{ left: pos.left + 'px', top: pos.top + 'px', width: '320px', maxHeight: 'calc(100vh - 16px)', overflowX: 'hidden', overflowY: 'auto' }">
		<div :style="{ height: '64px', background: banner }"></div>
		<div style="padding: 0 1em 1em; margin-top: -34px">
			<div class="row" style="align-items: flex-end">
				<div style="border: 4px solid var(--bg-elevated); border-radius: var(--avatar-radius); background: var(--bg-elevated)">
					<Avatar
						:nick="user.nick"
						:user="{ ...user, avatar: avatarUrl }"
						:size="72"
						presence
						:class="{ zoomable: avatarUrl && !avatarFailed }"
						:title="avatarUrl ? $t('Click to enlarge') : null"
						@click="zoomAvatar"
					/>
					<img v-if="avatarUrl" :src="avatarUrl" alt="" style="display: none" @error="avatarFailed = true" />
				</div>
				<div class="grow"></div>
				<span v-if="user.bot" class="bot-tag" style="margin-bottom: 0.6em">{{ $t("BOT") }}</span>
			</div>
			<div style="margin-top: 0.4em">
				<div style="font-size: 1.2em; font-weight: 800" :style="nickStyle(user.nick)">{{ meta["display-name"] || user.nick }}</div>
				<div class="muted" style="font-size: 0.9em">
					{{ user.nick }}<template v-if="meta.pronouns"> · {{ meta.pronouns }}</template>
				</div>
				<div v-if="meta.status" style="margin-top: 0.4em; font-size: 0.9em">{{ meta.status }}</div>
			</div>
			<div style="margin-top: 0.7em; font-size: 0.84em; display: grid; gap: 0.25em">
				<div v-if="user.away || whois?.away"><span class="chip" style="background: color-mix(in srgb, var(--warning) 20%, transparent); color: var(--warning)">{{ $t("Away") }}</span> {{ user.away || whois?.away }}</div>
				<div v-else-if="user.online === false"><span class="chip">{{ $t("Offline") }}</span></div>
				<div v-if="user.account || whois?.account"><Icon name="shield" :size="13" /> {{ $t("Account") }} <b>{{ user.account || whois?.account }}</b></div>
				<div v-if="user.realname || whois?.realname" class="muted">{{ user.realname || whois?.realname }}</div>
				<div v-if="(user.user || whois?.user) && (user.host || whois?.host)" class="faint" style="word-break: break-all">{{ user.user || whois?.user }}@{{ user.host || whois?.host }}</div>
				<div v-if="whois?.channels" class="faint" style="word-break: break-word">On {{ whois.channels }}</div>
				<div v-if="whois?.server" class="faint">{{ $t("via {server}", { server: whois.server }) }}</div>
				<div v-if="whois?.idle != null" class="faint">{{ $t("Idle {n} min", { n: Math.round(whois.idle / 60) }) }}<template v-if="whois.signon"> · {{ $t("signed on {when}", { when: relative(whois.signon) }) }}</template></div>
				<div v-if="whois?.secure" class="faint">{{ $t("🔒 Secure connection") }}</div>
				<div v-if="whois?.operator" class="faint">⭐ {{ whois.operator }}</div>
				<div v-for="[k, v] in extraMeta" :key="k" class="faint" style="word-break: break-all">
					{{ k }}: <a v-if="/^https?:\/\//.test(v)" :href="v" target="_blank" rel="noopener noreferrer">{{ v }}</a><template v-else>{{ v }}</template>
				</div>
				<div v-if="source" class="faint" style="font-size: 0.9em">{{ $t("Avatar from {source}", { source: $t(source) }) }}</div>
			</div>
			<div v-if="!isMe" class="row" style="margin-top: 0.9em; flex-wrap: wrap">
				<button class="btn primary sm" @click="message"><Icon name="send" :size="14" /> {{ $t("Message") }}</button>
				<button class="btn sm" @click="mention">{{ $t("Mention") }}</button>
				<button class="btn sm" :title="$t('All actions (or right-click a nick)')" @click="moreActions"><Icon name="more" :size="14" /> {{ $t("Actions") }}</button>
			</div>
			<div v-else style="margin-top: 0.9em">
				<button class="btn sm" @click="state.ui.userCard = null; state.ui.modal = 'settings'; state.ui.modalArg = { tab: 'profile' }">{{ $t("Edit profile") }}</button>
			</div>
		</div>
	</div>
</template>
