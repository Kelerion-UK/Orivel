<script>
import { computed as shared } from "vue";
import { state as app } from "../store.js";
import { compileColours } from "../lib/rule-mentions.js";
// One matcher for every message on screen, rebuilt only when the rules change
const colourOf = shared(() => compileColours(app.settings?.highlightRules));
</script>
<script setup>
import { t } from "../lib/i18n.js";
import { computed, ref, watch, onUnmounted } from "vue";
import { state, getUser, send, request, toast, openUserMenu, sendReaction, hideMessages, trustedDM, lookupReply, loadContext } from "../store.js";
import { nickColor, nickStyle as nickStyleFor, stripFormatting, extractUrls, fold } from "../lib/format.js";
import { formatTime, formatFull } from "../lib/time.js";
import { QUICK_REACTIONS } from "../lib/emoji.js";
import Avatar from "./Avatar.vue";
import RichText from "./RichText.vue";
import Icon from "./Icon.vue";
import LinkPreview from "./LinkPreview.vue";
import EmojiPicker from "./EmojiPicker.vue";

const props = defineProps({ msg: Object, first: Boolean, buffer: Object });
const emit = defineEmits(["jump"]);

const net = computed(() => state.networks[props.buffer.netId]);
const user = computed(() => getUser(props.buffer.netId, props.msg.nick));
const displayName = computed(() => (state.prefs.showDisplayNames ? user.value?.meta?.["display-name"] : null));
// A highlight rule can have its own colour (Settings → Notifications); without one, the theme's is used
const ruleColour = computed(() => (props.msg.highlight ? colourOf.value(props.msg, props.buffer.name, props.buffer.netId) : null));
const nickStyle = computed(() => nickStyleFor(props.msg.nick, user.value?.meta?.color));
const features = computed(() => net.value?.features || {});
// Reactions and replies point at the server's message ID. Messages without one (sent before
// message-tags, or imported from The Lounge's logs) can't be reacted or replied to.
const hasServerId = computed(() => !/^(l-|tl-|t-)/.test(props.msg.id) && !props.msg.imported);
const canReact = computed(
	() => features.value.reactions && !state.reactionsDropped?.[props.buffer.netId] && hasServerId.value && !props.msg.pending && props.buffer.type !== "server",
);
const showHoverReactions = computed(() => canReact.value && state.prefs.hoverReactions !== false);
const canReply = computed(() => features.value.replies && hasServerId.value && !props.msg.pending && props.buffer.type !== "server");
const myModes = computed(() => state.members[props.buffer.id]?.[fold(net.value?.nick)] || "");
// /me lines read the same everywhere: "* Kestrel boos" on one line (the first one of a group sits in the heading)
// Show the heading (avatar, nick, time): first message of a group, and every /me line in Classic IRC
const head = computed(() => props.first || (state.prefs.layout === "classic" && props.msg.type === "action"));
// /me lines: Modern puts the first one in the heading; Bubbles keeps every one inside its bubble;
// either way each reads "* Kestrel boos".
const layout = computed(() => state.prefs.layout || "modern");
const isAction = computed(() => props.msg.type === "action" && !props.msg.redacted);
const actionInHead = computed(() => head.value && isAction.value && layout.value === "modern");
const inlineActionNick = computed(() => isAction.value && (!head.value || layout.value === "bubbles"));
const hasBody = computed(() => !actionInHead.value || urls.value.length || reactions.value.length || props.msg.failed);
const orivelOnly = computed(() => !features.value.redaction && features.value.orivelDelete);
// Without server support, "Delete for Orivel users" is only offered when someone else on this Orivel server
// actually has a copy (checked when the menu opens): pointless for a DM with someone on IRCCloud.
const orivelCopies = ref(null);
async function checkOrivelCopies() {
	orivelCopies.value = null;
	if (!orivelOnly.value || !hasServerId.value || props.msg.redacted) return;
	const r = await request({ t: "delete-check", netId: props.buffer.netId, bufId: props.buffer.id, msgid: props.msg.id }, 5000).catch(() => null);
	orivelCopies.value = r?.count ?? 0;
}
const canRedact = computed(() => (features.value.redaction || (features.value.orivelDelete && hasServerId.value && orivelCopies.value > 0)) && !props.msg.redacted && !props.msg.id.startsWith("l-") && (props.msg.self || /[qaoh]/.test(myModes.value)));

const replied = computed(() => {
	if (!props.msg.replyTo) return null;
	const here = (state.messages[props.buffer.id] || []).find((m) => m.id === props.msg.replyTo);
	if (here) return here;
	const l = state.replyLookups[props.buffer.id + "|" + props.msg.replyTo];
	if (l?.msg) return { ...l.msg, outside: true };
	return { missing: true, loading: !l || !!l.loading };
});
// Not in the window: ask for it once (this user's history first, then the IRC server's)
watch(
	() => replied.value?.missing && props.msg.replyTo,
	(id) => id && lookupReply(props.buffer.id, id),
	{ immediate: true },
);
async function openReplied() {
	const r = replied.value;
	if (!r || r.missing) return;
	// From this user's history: load the conversation around it, then show it. From the IRC server's
	// history only: there is nothing of ours to show, so the line above is all there is.
	if (r.outside) {
		if (r.fromServer) return;
		await loadContext(props.buffer.id, r);
	}
	emit("jump", r.id);
}

// A DM from someone you've never written to (and who isn't on your notify list): its link previews wait
// for a click. Fetching one when the message is shown would tell the sender you'd seen it, and when.
const previewAsk = computed(() => props.buffer.type === "query" && !props.msg.self && !trustedDM(props.buffer));
const urls = computed(() => (state.prefs.linkPreviews && !props.msg.redacted ? extractUrls(props.msg.text).slice(0, 3) : []));
const reactions = computed(() =>
	Object.entries(props.msg.reactions || {}).map(([emoji, nicks]) => ({ emoji, nicks, mine: nicks.some((n) => fold(n) === fold(net.value?.nick)) })),
);

const pickerOpen = ref(false);
const menuOpen = ref(false);
// Menus stay open until you click elsewhere, press Esc or pick something — moving the mouse off
// the message (e.g. across the gap to the menu) doesn't close them.
const actionsEl = ref(null);
function onOutside(e) {
	if (e.type === "keydown" ? e.key === "Escape" : !actionsEl.value?.contains(e.target)) {
		pickerOpen.value = false;
		menuOpen.value = false;
	}
}
watch(
	() => pickerOpen.value || menuOpen.value,
	(open) => {
		const fn = open ? "addEventListener" : "removeEventListener";
		document[fn]("mousedown", onOutside, true);
		document[fn]("keydown", onOutside, true);
	},
);
onUnmounted(() => {
	document.removeEventListener("mousedown", onOutside, true);
	document.removeEventListener("keydown", onOutside, true);
});
// Popups open upwards when the message is near the bottom of the chat, so they're never cut off
const popUp = ref(false);
function placePopup(e, needed) {
	const r = e.currentTarget.getBoundingClientRect();
	const scroller = e.currentTarget.closest(".messages, .message-list, .msg-scroll");
	const bottom = scroller ? scroller.getBoundingClientRect().bottom : innerHeight;
	popUp.value = r.bottom + needed > bottom && r.top - needed > 0;
}
const popStyle = computed(() => (popUp.value ? "position: absolute; right: 0; bottom: 36px" : "position: absolute; right: 0; top: 36px"));

function react(emoji, remove = false) {
	sendReaction(props.buffer.id, props.msg.id, emoji, remove);
	pickerOpen.value = false;
}
// Editing your own message (Orivel users on this network see the change; other clients keep the original).
const canEdit = computed(() => props.msg.self && !props.msg.pending && !props.msg.redacted && ["message", "action"].includes(props.msg.type) && !props.msg.id.startsWith("l-") && props.buffer.type !== "server");
const editedTitle = computed(() => {
	const m = props.msg;
	const when = new Date(m.editedAt).toLocaleString();
	const was = (m.edits || []).at(-1)?.text;
	return `Edited ${when}${was ? `\nWas: ${was}` : ""}\nOnly Orivel users see edits; other IRC clients still show the original.`;
});
function startEdit() {
	menuOpen.value = false;
	state.ui.editing = { bufId: props.buffer.id, netId: props.buffer.netId, msgid: props.msg.id, text: props.msg.text };
}

function reply() {
	state.ui.replyTo = { bufId: props.buffer.id, msg: props.msg };
	document.querySelector(".composer textarea")?.focus();
}
function redact() {
	const q = orivelOnly.value
		? "Delete this message for everyone using this Orivel server?\n\nThis IRC server can't delete messages itself, so people using other IRC apps will still see it."
		: "Delete this message for everyone?";
	menuOpen.value = false;
	if (!confirm(q)) return;
	send({ t: "redact", netId: props.buffer.netId, bufId: props.buffer.id, msgid: props.msg.id });
	menuOpen.value = false;
}
async function saveIt() {
	menuOpen.value = false;
	const r = await request({ t: "save-message", netId: props.buffer.netId, bufId: props.buffer.id, msgid: props.msg.id });
	toast(r?.ok ? t("Saved. Find it under Search → Saved.") : r?.error || t("Couldn't save that"), r?.ok ? "info" : "error");
}
function hideForMe(e) {
	// Shift-click skips the question
	menuOpen.value = false;
	if (!e?.shiftKey && !confirm(t("Delete this message from your history?\n\nOnly you stop seeing it, on all your devices. Everyone else still has it."))) return;
	hideMessages(props.buffer.id, [props.msg.id]);
	menuOpen.value = false;
}
function copy() {
	navigator.clipboard?.writeText(stripFormatting(props.msg.text));
	toast(t("Copied"));
	menuOpen.value = false;
}
function selectText() {
	state.ui.selectText = { text: stripFormatting(props.msg.text) };
	menuOpen.value = false;
}
function copyId() {
	navigator.clipboard?.writeText(props.msg.id);
	toast(t("Message ID copied"));
	menuOpen.value = false;
}
function quote() {
	const ta = document.querySelector(".composer textarea");
	if (ta) {
		ta.value = `> ${props.msg.nick}: ${stripFormatting(props.msg.text)}\n` + ta.value;
		ta.dispatchEvent(new Event("input"));
		ta.focus();
	}
	menuOpen.value = false;
}
// Touch: press and hold a message for its menu (iOS never sends contextmenu; Android's
// long-press would otherwise select text).
let pressTimer = null;
let pressAt = null;
function touchStart(e) {
	if (e.touches.length !== 1 || e.target.closest("a, button, img, video, audio, input, textarea, .msg-actions")) return;
	pressAt = { x: e.touches[0].clientX, y: e.touches[0].clientY };
	clearTimeout(pressTimer);
	pressTimer = setTimeout(() => {
		pressTimer = null;
		const more = actionsEl.value?.querySelector('button[title="More"]');
		if (!more) return;
		navigator.vibrate?.(12);
		more.click();
	}, 480);
}
function touchMove(e) {
	if (pressTimer && pressAt && Math.hypot(e.touches[0].clientX - pressAt.x, e.touches[0].clientY - pressAt.y) > 10) {
		clearTimeout(pressTimer);
		pressTimer = null;
	}
}
function touchEnd() {
	clearTimeout(pressTimer);
	pressTimer = null;
}
function openUser(e) {
	state.ui.userCard = { netId: props.buffer.netId, nick: props.msg.nick, x: e.clientX, y: e.clientY };
}
</script>

<template>
	<div
		class="msg"
		:data-nick="msg.nick"
		@touchstart.passive="touchStart"
		@touchmove.passive="touchMove"
		@touchend="touchEnd"
		@touchcancel="touchEnd"
		:class="[msg.type, { first: head, self: msg.self, highlight: msg.highlight && (buffer.type !== 'query' || ruleColour), pending: msg.pending, failed: msg.failed, redacted: msg.redacted }]"
		:style="ruleColour ? { '--mention-border': ruleColour, '--mention-bg': `color-mix(in srgb, ${ruleColour} 20%, transparent)` } : null"
	>
		<div class="gutter">
			<Avatar v-if="head" :nick="msg.nick" :user="user" :size="40" style="cursor: pointer" @click="openUser" @contextmenu="openUserMenu($event, buffer.netId, msg.nick, buffer.id)" />
			<span v-else class="ts-hover">{{ formatTime(msg.time) }}</span>
		</div>
		<div v-if="replied" class="reply-ctx" :class="{ 'from-server': replied.fromServer }" :title="replied.fromServer ? $t('From the server\'s history: it isn\'t in yours') : ''" @click="openReplied">
			<template v-if="replied.missing"><span class="faint">{{ replied.loading ? $t("↪ replying to an earlier message…") : $t("↪ replying to a message that isn't loaded") }}</span></template>
			<template v-else>
				<Avatar :nick="replied.nick" :user="getUser(buffer.netId, replied.nick)" :size="16" />
				<b :style="nickStyleFor(replied.nick)">{{ replied.nick }}</b>
				<span class="snippet">{{ stripFormatting(replied.text) }}</span>
			</template>
		</div>
		<div v-if="head" class="msg-head">
			<span class="msg-nick" :style="nickStyle" @click="openUser" @contextmenu="openUserMenu($event, buffer.netId, msg.nick, buffer.id)">{{ msg.type === "action" && layout !== "bubbles" ? "* " : "" }}{{ displayName || msg.nick }}</span>
			<span v-if="actionInHead" class="head-action"><RichText :text="msg.text" :net-id="buffer.netId" :nick="msg.self ? null : net?.nick" /><span v-if="msg.editedAt" class="edited-mark" :title="editedTitle"> {{ $t("(edited)") }}</span></span>
			<span v-if="displayName && displayName !== msg.nick && !actionInHead" class="msg-dn-nick">{{ msg.nick }}</span>
			<span v-if="msg.bot || user?.bot" class="bot-tag">{{ $t("BOT") }}</span>
			<span v-if="msg.statusmsg" class="chip">to {{ msg.statusmsg }}{{ buffer.name }}</span>
			<span class="msg-time" :title="formatFull(msg.time)">{{ formatTime(msg.time) }}</span>
		</div>
		<div v-if="hasBody" class="msg-body">
			<div v-if="!actionInHead || msg.failed" class="msg-text">
				<template v-if="actionInHead"></template>
				<template v-else-if="msg.redacted">{{ msg.redacted.by && msg.redacted.by !== msg.nick ? $t("message deleted by {nick}", { nick: msg.redacted.by }) : $t("message deleted") }}{{ msg.redacted.reason ? `: ${msg.redacted.reason}` : "" }}</template>
				<template v-else>
					<span v-if="inlineActionNick" class="msg-nick action-nick" :style="nickStyle">* {{ displayName || msg.nick }}</span>{{ inlineActionNick ? " " : "" }}<RichText :text="msg.text" :net-id="buffer.netId" :nick="msg.self ? null : net?.nick" :sender="msg.nick" :buffer-name="buffer.name" /><span v-if="msg.editedAt && !actionInHead" class="edited-mark" :title="editedTitle"> {{ $t("(edited)") }}</span>
				</template>
				<span v-if="msg.failed" class="faint" style="font-size: 0.78em"> {{ $t("— not confirmed by server") }}</span>
			</div>
			<div v-if="urls.length" class="previews">
				<LinkPreview v-for="u in buffer.request ? [] : urls" :key="u" :url="u" :ask="previewAsk" />
			</div>
			<div v-if="reactions.length" class="reactions">
				<button v-for="r in reactions" :key="r.emoji" class="reaction" :class="{ mine: r.mine }" :data-emoji="r.emoji" :title="r.nicks.join(', ')" :disabled="!canReact" @click="react(r.emoji, r.mine)">
					{{ r.emoji }} <b>{{ r.nicks.length }}</b>
				</button>
			</div>
		</div>
		<div v-if="!msg.pending && buffer.type !== 'server'" ref="actionsEl" class="msg-actions" :class="{ open: pickerOpen || menuOpen }">
			<template v-if="showHoverReactions">
				<button v-for="e in QUICK_REACTIONS.slice(0, 3)" :key="e" class="quick" :data-emoji="e" :title="$t('React ') + e" @click="react(e)">{{ e }}</button>
				<button class="icon-btn" :title="$t('Add reaction')" @click="placePopup($event, 380); pickerOpen = !pickerOpen; menuOpen = false"><Icon name="smile" /></button>
			</template>
			<button v-if="canReply" class="icon-btn" :title="$t('Reply')" @click="reply"><Icon name="reply" /></button>
			<button class="icon-btn" :title="$t('More')" @click="placePopup($event, 300); menuOpen = !menuOpen; pickerOpen = false; if (menuOpen) checkOrivelCopies()"><Icon name="more" /></button>
			<EmojiPicker v-if="pickerOpen" :style="popStyle" @pick="react" />
			<div v-if="menuOpen" class="popover menu" :style="popStyle">
				<div class="menu-item" @click="copy"><Icon name="copy" :size="16" /> {{ $t("Copy text") }}</div>
				<div class="menu-item" :title="$t('Open the text where you can select part of it')" @click="selectText"><Icon name="list" :size="16" /> {{ $t("Select text") }}</div>
				<div class="menu-item" @click="quote"><Icon name="reply" :size="16" /> {{ $t("Quote") }}</div>
				<div v-if="!state.guest && !msg.redacted && !msg.pending" class="menu-item" @click="saveIt"><Icon name="pin" :size="16" /> {{ $t("Save message") }}</div>
				<div v-if="canEdit" class="menu-item" :title="$t('Orivel users on this network see the change; other IRC clients keep the original')" @click="startEdit"><Icon name="edit" :size="16" /> {{ $t("Edit (for Orivel users)") }}</div>
				<div v-if="!msg.self" class="menu-item" @click="openUser($event); menuOpen = false"><Icon name="user" :size="16" /> {{ $t("View profile") }}</div>
				<div v-if="!msg.id.startsWith('l-')" class="menu-item" @click="copyId"><Icon name="hash" :size="16" /> {{ $t("Copy message ID") }}</div>
				<div class="menu-sep"></div>
				<div class="menu-item danger" :title="$t('Shift-click to skip the question')" @click="hideForMe"><Icon name="eye-off" :size="16" /> {{ $t("Delete for me") }}</div>
				<div v-if="canRedact" class="menu-item danger" @click="redact"><Icon name="trash" :size="16" /> {{ orivelOnly ? $t("Delete for Orivel users ({n})", { n: orivelCopies }) : $t("Delete for everyone") }}</div>
			</div>
		</div>
	</div>
</template>
