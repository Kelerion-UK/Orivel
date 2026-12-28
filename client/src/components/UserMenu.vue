<script setup>
import { t } from "../lib/i18n.js";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { state, send, getUser, openQuery, toast, openModal, setNickColor, setCallAllowed } from "../store.js";
import { buildContext, menuSections, templateFor, expand, label } from "../lib/menuContext.js";
import { missingKeys, fill, PROFILES, DURATION_PRESETS, secondClickLabel } from "../lib/actions.js";
import { nickColor, nickStyle, customNickColor } from "../lib/format.js";
import { startCall } from "../lib/calls.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";
import { addonUserSections } from "../lib/addons.js";

const m = computed(() => state.ui.userMenu);
const ctx = computed(() => buildContext(m.value.netId, m.value.nick, m.value.bufId, m.value.hint));
const sections = computed(() => {
	const list = [...menuSections(ctx.value), ...addonUserSections({ net: ctx.value.net, netId: m.value.netId, nick: m.value.nick, user: getUser(m.value.netId, m.value.nick) })];
	const x = m.value.extra;
	if (!x?.items?.length) return list;
	// an add-on's section repeats some everyday items at the top (WHOIS, Previous messages): show each once
	const dup = new Set(x.items.map((i) => i.label));
	const rest = list.map((s) => ({ ...s, items: s.items.filter((i) => !dup.has(i.label)) })).filter((s) => s.items.length);
	return [{ id: "extra-" + x.label.toLowerCase(), label: x.label, items: x.items }, ...rest];
});
const el = ref(null);
// Opers get every section, which no longer fits on screen: their role sections become submenus
// (a › row with a flyout beside the menu). Everyone else keeps the plain list.
const SUB_IDS = ["chanop", "ircop", "custom"];
const useSubs = computed(() => !!ctx.value.amOper);
const isSub = (s) => useSubs.value && SUB_IDS.includes(s.id);
const sub = ref(null); // { id, items, left, top, maxHeight }
const subEl = ref(null);
let subTimer = null;
function openSub(s, e) {
	clearTimeout(subTimer);
	if (sub.value?.id === s.id) return;
	const row = e.currentTarget.getBoundingClientRect();
	const menu = el.value.getBoundingClientRect();
	const w = 250;
	const left = menu.right + w + 4 <= innerWidth ? menu.right + 2 : Math.max(4, menu.left - w - 2);
	sub.value = { id: s.id, items: s.items, left, top: row.top - 4, maxHeight: innerHeight - 12 };
	nextTick(() => {
		if (!subEl.value || sub.value?.id !== s.id) return;
		const h = Math.min(subEl.value.offsetHeight, innerHeight - 12);
		sub.value.top = Math.max(6, Math.min(sub.value.top, innerHeight - h - 6));
	});
}
function toggleSub(s, e) {
	if (sub.value?.id === s.id) sub.value = null;
	else openSub(s, e);
}
function leaveSub() {
	clearTimeout(subTimer);
	subTimer = setTimeout(() => (sub.value = null), 300);
}
const keepSub = () => clearTimeout(subTimer);
const pos = ref({ left: m.value.x, top: m.value.y });
const prompt = ref(null);
const collapsed = ref(JSON.parse(localStorage.getItem("orivel.menuCollapsed") || "{}"));
function toggleSection(id) {
	collapsed.value = { ...collapsed.value, [id]: !collapsed.value[id] };
	localStorage.setItem("orivel.menuCollapsed", JSON.stringify(collapsed.value));
} // { action, template, fields: [{key,label,value,hint}] }

const PROMPT_LABELS = { reason: /* i18n */ "Reason", duration: /* i18n */ "Duration", newnick: /* i18n */ "New nick", newhost: /* i18n */ "New host", target: /* i18n */ "Channel", pattern: /* i18n */ "Pattern" };
const profileLabel = computed(() => PROFILES.find((p) => p.id === state.prefs.menuProfile)?.label);

function close() {
	state.ui.userMenu = null;
}
function outside(e) {
	if (el.value && !el.value.contains(e.target) && !subEl.value?.contains(e.target)) close();
}
// Always fully on screen: open at the pointer, shifted up/left as far as needed; taller than the
// window → pinned to the top and scrolls. Re-checked whenever a section is expanded/collapsed.
function place() {
	if (!el.value) return;
	// offset sizes, not getBoundingClientRect: the opening animation scales the menu slightly
	const w = el.value.offsetWidth;
	const h = Math.min(el.value.offsetHeight, innerHeight - 12);
	pos.value = { left: Math.max(6, Math.min(m.value.x, innerWidth - w - 6)), top: Math.max(6, Math.min(m.value.y, innerHeight - h - 6)) };
}
let ro = null;
onMounted(async () => {
	await nextTick();
	place();
	ro = new ResizeObserver(place);
	ro.observe(el.value);
	addEventListener("resize", place);
	setTimeout(() => window.addEventListener("mousedown", outside), 0);
});
onBeforeUnmount(() => {
	window.removeEventListener("mousedown", outside);
	removeEventListener("resize", place);
	ro?.disconnect();
	clearTimeout(subTimer);
});

function run(lines, action = null) {
	const c = ctx.value;
	const bufId = c.bufId && state.buffers[c.bufId]?.netId === c.netId ? c.bufId : null;
	const quiet = !!action?.noReply; // "the server doesn't answer this": no "No reply from the server"
	for (const text of lines) send({ t: "send", netId: c.netId, bufId, text: text.startsWith("/") ? text : "/" + text, quiet });
}

const armed = ref(null); // an action waiting for its second click (it can't be undone)

function choose(action) {
	if (secondClickLabel(action) && armed.value !== action.id) {
		armed.value = action.id;
		return;
	}
	if (action.run) {
		action.run();
		return close();
	}
	const c = ctx.value;
	if (action.builtin) {
		if (action.builtin === "profile") state.ui.userCard = { netId: c.netId, nick: c.nick, x: m.value.x, y: m.value.y };
		else if (action.builtin === "message") openQuery(c.netId, c.nick);
		else if (action.builtin === "call") startCall(c.netId, c.nick);
		else if (action.builtin === "videocall") startCall(c.netId, c.nick, true);
		else if (action.builtin === "callallow" || action.builtin === "callblock") setCallAllowed(c.netId, c.nick, action.builtin === "callallow");
		else if (action.builtin === "mention") {
			const ta = document.querySelector(".composer textarea");
			if (ta) {
				ta.value = (ta.value ? ta.value + " " : "") + c.nick + (ta.value ? " " : ": ");
				ta.dispatchEvent(new Event("input"));
				ta.focus();
			}
		} else if (action.builtin.startsWith("copy:")) {
			navigator.clipboard?.writeText(fill(action.builtin.slice(5), c.vals));
			toast(t("Copied"));
		}
		close();
		return;
	}
	const template = templateFor(action, c);
	// Look for things to ask in the template itself, not after filling it in: a nick like
	// "ka`ziah{T}" contains {T}, which isn't a question.
	const keys = missingKeys(template, c.vals).filter((k) => k !== "minutes");
	const needMinutes = template.includes("{minutes}");
	const fields = [];
	for (const p of action.prompts || []) {
		if (p.options) {
			// A choice (e.g. which mask to G-line): only if this server's command uses it.
			if (!template.includes(`{${p.key}}`)) continue;
			const options = p.options(c);
			if (!options.length) {
				// IRCCloud user whose uid we don't know yet: refuse rather than guess a shared mask.
				if (c.sharedGateway) {
					toast(t("IRCCloud user: their uid/sid ident isn't known yet — WHOIS them first, so only they are matched"), "error");
					return close();
				}
				continue;
			}
			fields.push({ key: p.key, label: p.label, options, value: options[0].value, hint: c.sharedGateway ? t("IRCCloud user: matched by their unique ident only, never IRCCloud's shared hosts or IPs") : !c.userObj?.ip ? t("Real IP unknown — do a “Remote WHOIS” first for IP/range choices") : "" });
		} else fields.push({ key: p.key, label: p.label, hint: p.hint, presets: p.presets, value: fill(p.default ?? "", c.vals) });
	}
	for (const k of keys) if (!fields.some((f) => f.key === k)) fields.push({ key: k, label: PROMPT_LABELS[k] || k, value: "" });
	if (needMinutes && !fields.some((f) => f.key === "duration")) fields.push({ key: "duration", label: "Duration", value: "1d", hint: "Or type one: 30m, 2h, 3d, 2w…", presets: DURATION_PRESETS });
	// A dialog only when there is something to ask (a reason, a duration…) or you asked for a confirmation.
	if (!fields.length && !action.confirm && !(action.custom && action.danger)) {
		run(expand(template, c), action);
		close();
		return;
	}
	prompt.value = reactive({ action, template, fields });
}

const preview = computed(() => {
	if (!prompt.value) return [];
	const answers = Object.fromEntries(prompt.value.fields.map((f) => [f.key, f.value]));
	return expand(prompt.value.template, ctx.value, answers);
});
function confirmPrompt() {
	run(preview.value, prompt.value.action);
	prompt.value = null;
	close();
}
// Colour for this person's name (or your own), only in your Orivel
const SWATCHES = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#0090ff", "#8e4ec6", "#d6409f"];
const mine = computed(() => customNickColor(ctx.value.nick));
function pickColour(c) {
	setNickColor(ctx.value.nick, c);
}

function configure() {
	close();
	openModal("settings", { tab: "menus" });
}
</script>

<template>
	<Teleport to="body">
		<div v-if="!prompt" ref="el" class="popover menu" :style="{ left: pos.left + 'px', top: pos.top + 'px', width: '250px', maxHeight: 'calc(100vh - 12px)', overflowY: 'auto', overscrollBehavior: 'contain' }" @contextmenu.prevent>
			<div class="row" style="padding: 0.45em 0.55em 0.5em; gap: 0.55em">
				<Avatar :nick="ctx.nick" :user="ctx.userObj" :size="28" presence />
				<div style="min-width: 0; line-height: 1.2">
					<b :style="nickStyle(ctx.nick)">{{ ctx.nick }}</b>
					<div class="faint" style="font-size: 0.74em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
						{{ ctx.targetModes ? "+" + ctx.targetModes + " · " : "" }}{{ ctx.account ? $t("account ") + ctx.account : ctx.host || "" }}
					</div>
				</div>
				<span v-if="ctx.userObj.oper" class="chip" :title="$t('IRC operator')">{{ $t("oper") }}</span>
			</div>
			<div class="nick-swatches" :title="$t('Colour for {nick}\'s name — only you see it', { nick: ctx.nick })">
				<button v-for="c in SWATCHES" :key="c" type="button" class="swatch" :class="{ on: mine === c }" :style="{ background: c }" :aria-label="$t('Colour ') + c" @click="pickColour(c)"></button>
				<label class="swatch custom" :title="$t('Any colour…')" :style="mine && !SWATCHES.includes(mine) ? { background: mine } : null">
					<input type="color" :value="mine || '#8b7cff'" @change="pickColour($event.target.value)" />
				</label>
				<button v-if="mine" type="button" class="swatch reset" :title="$t('Back to the usual colour')" @click="pickColour(null)">×</button>
			</div>
			<template v-for="s in sections" :key="s.id">
				<template v-if="isSub(s)">
					<div v-if="!isSub(sections[sections.indexOf(s) - 1] || {})" class="menu-sep"></div>
					<div class="menu-item sub-row" :class="{ on: sub?.id === s.id }" @mouseenter="openSub(s, $event)" @mouseleave="leaveSub" @click.stop="toggleSub(s, $event)">
						<Icon :name="s.id === 'ircop' ? 'shield' : s.id === 'chanop' ? 'hash' : 'terminal'" :size="15" />
						<span class="grow">{{ $t(s.label) }}</span>
						<span v-if="s.id === 'chanop' && !ctx.amChanop" class="faint" style="font-size: 0.8em">{{ $t("not opped") }}</span>
						<span class="faint" style="font-size: 0.8em">{{ s.items.length }}</span>
						<Icon name="chevron-down" :size="12" style="transform: rotate(-90deg)" />
					</div>
				</template>
				<template v-else>
				<div class="menu-sep"></div>
				<div class="section-label" style="padding: 0.35em 0.65em 0.15em; display: flex; gap: 0.4em; cursor: pointer; align-items: center" :title="collapsed[s.id] ? $t('Expand') : $t('Collapse')" @click="toggleSection(s.id)">
					<Icon name="chevron-down" :size="11" :style="collapsed[s.id] ? 'transform: rotate(-90deg)' : ''" />
					{{ $t(s.label) }}<template v-if="collapsed[s.id]"> ({{ s.items.length }})</template>
					<span v-if="s.id === 'chanop' && !ctx.amChanop" class="faint" style="text-transform: none; letter-spacing: 0" :title="$t('You don\'t have +o/+h here')">{{ $t("· not opped") }}</span>
					<span v-if="s.id === 'ircop' && !ctx.amOper" class="faint" style="text-transform: none; letter-spacing: 0" :title="$t('You\'re not opered up')">{{ $t("· not opered") }}</span>
				</div>
				<div v-for="a in collapsed[s.id] ? [] : s.items" :key="a.id" class="menu-item" :class="{ danger: a.danger }" style="padding-top: 0.34em; padding-bottom: 0.34em" @click="choose(a)">
					<Icon :name="a.icon || 'terminal'" :size="15" /> {{ armed === a.id ? $t(secondClickLabel(a)) : a.run ? $t(a.label) : label(a, ctx) }}
				</div>
				</template>
			</template>
			<div class="menu-sep"></div>
			<div class="menu-item faint" style="font-size: 0.8em" @click="configure"><Icon name="settings" :size="14" /> {{ $t("Menu: {profile} — customise…", { profile: $t(profileLabel || "") }) }}</div>
		</div>

		<div v-if="!prompt && sub" ref="subEl" class="popover menu" :style="{ left: sub.left + 'px', top: sub.top + 'px', width: '250px', maxHeight: sub.maxHeight + 'px', overflowY: 'auto', overscrollBehavior: 'contain' }" @mouseenter="keepSub" @mouseleave="leaveSub" @contextmenu.prevent>
			<div v-for="a in sub.items" :key="a.id" class="menu-item" :class="{ danger: a.danger }" style="padding-top: 0.34em; padding-bottom: 0.34em" @click="choose(a)">
				<Icon :name="a.icon || 'terminal'" :size="15" /> {{ armed === a.id ? $t(secondClickLabel(a)) : a.run ? $t(a.label) : label(a, ctx) }}
			</div>
		</div>

		<div v-if="prompt" class="backdrop" @mousedown.self="prompt = null; close()">
			<form class="modal" style="width: min(460px, 100%)" @submit.prevent="confirmPrompt">
				<div class="modal-head">
					<Icon :name="prompt.action.icon || 'terminal'" />
					<h2>{{ label(prompt.action, ctx).replace(/…$/, "") }} — {{ ctx.nick }}</h2>
				</div>
				<div class="modal-body">
					<div v-for="(f, i) in prompt.fields" :key="f.key" class="field">
						<label>{{ $t(f.label) }}</label>
						<select v-if="f.options" v-model="f.value" class="select mono-select">
							<option v-for="o in f.options" :key="o.value" :value="o.value">{{ $t(o.label) }}</option>
						</select>
						<input v-else v-model="f.value" class="input" :autofocus="i === 0" />
						<div v-if="f.presets" class="presets">
							<button v-for="pr in f.presets" :key="pr.value" type="button" class="btn sm" :class="{ on: f.value === pr.value, danger: pr.value === '0' }" @click="f.value = pr.value">{{ $t(pr.label) }}</button>
						</div>
						<span v-if="f.hint" class="hint">{{ $t(f.hint) }}</span>
					</div>
					<label class="label">{{ $t("Will send") }}</label>
					<pre class="raw-log" style="height: auto; max-height: 140px; margin: 0.35em 0 0; word-break: break-word"><div v-for="l in preview" :key="l" class="out">{{ l }}</div></pre>
					<p v-if="prompt.action.role === 'ircop'" class="hint">{{ $t("Oper command syntax:") }} <b>{{ ctx.family }}</b>{{ $t(". Change it in Settings → Right-click menus if your IRCd differs.") }}</p>
				</div>
				<div class="modal-foot">
					<button type="button" class="btn" @click="prompt = null; close()">{{ $t("Cancel") }}</button>
					<button class="btn" :class="prompt.action.danger ? 'danger' : 'primary'">{{ prompt.action.danger ? $t("Confirm") : $t("Send") }}</button>
				</div>
			</form>
		</div>
	</Teleport>
</template>

<style scoped>
.sub-row { gap: 0.5em; }
.sub-row.on { background: var(--hover, rgba(127, 127, 127, 0.15)); }
.nick-swatches { display: flex; flex-wrap: nowrap; gap: 5px; padding: 0 0.6em 0.5em; align-items: center; }
.swatch { box-sizing: border-box; width: 18px; height: 18px; flex: none; border-radius: 50%; border: 2px solid transparent; padding: 0; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.25); }
.swatch.on { border-color: var(--text); }
.swatch.custom { position: relative; overflow: hidden; background: conic-gradient(red, yellow, lime, cyan, blue, magenta, red); }
.swatch.custom input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; border: 0; padding: 0; }
.swatch.reset { min-width: 0; margin: 0; background: none; color: var(--text-muted); font-size: 13px; line-height: 12px; box-shadow: none; }
</style>
