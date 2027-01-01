<script setup>
import { computed, onMounted, ref } from "vue";
import { state, request, closeModal, setActive, trustedDM } from "../store.js";
import LinkTile from "./LinkTile.vue";
import { t } from "../lib/i18n.js";
import { stripFormatting, nickColor, extractUrls } from "../lib/format.js";
import { formatFull } from "../lib/time.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";
import { useDialogFocus } from "../lib/dialog-focus.js";
import { mentionMatches } from "../lib/rule-mentions.js";

const arg = state.ui.modalArg || {};
// "search" | "mentions" | "saved" | "links" | "date"
const mode = ref(arg.mode || (arg.mentions ? "mentions" : "search"));
const date = ref("");
const scopeBuf = ref(arg.bufId || null);
const q = ref("");
const box = ref(null);
const focusBox = useDialogFocus(box);
// Mentions opened from a highlight rule's count (Settings → Notifications): only what that rule matches
const rule = ref(arg.rule || null);
const results = ref([]);
const busy = ref(false);
const partial = ref(""); // which part ran out of time before the oldest messages: "text", "names" or neither
const more = ref(false); // Search and Links: older pages to load as you scroll
const loadingMore = ref(false);
async function loadMore() {
	if (!more.value || loadingMore.value || busy.value) return;
	if (mode.value === "search") {
		loadingMore.value = true;
		await older();
		loadingMore.value = false;
		return;
	}
	if (mode.value !== "links" || !results.value.length) return;
	loadingMore.value = true;
	const b = scopeBuf.value ? state.buffers[scopeBuf.value] : null;
	const before = results.value[results.value.length - 1].msg.time;
	const r = await request({ t: "links", netId: b?.netId, bufId: b?.id, before });
	loadingMore.value = false;
	if (mode.value !== "links") return;
	const seen = new Set(results.value.map((x) => x.netId + x.msg.id));
	results.value.push(...(r?.results || []).filter((x) => !seen.has(x.netId + x.msg.id)));
	more.value = !!r?.more;
}
function onScroll(e) {
	const el = e.target;
	if (el.scrollTop + el.clientHeight > el.scrollHeight - 600) loadMore();
}
let timer;
let runs = 0; // only the newest search may show its answer: an older, slower one mustn't replace it

async function run() {
	busy.value = true;
	let r;
	const asked = mode.value;
	const mine = ++runs;
	const b = scopeBuf.value ? state.buffers[scopeBuf.value] : null;
	if (mode.value === "mentions") r = await request({ t: "mentions" });
	else if (mode.value === "saved") r = await request({ t: "saved" });
	else if (mode.value === "links") r = await request({ t: "links", netId: b?.netId, bufId: b?.id });
	else if (mode.value === "date") {
		const here = state.buffers[arg.bufId];
		if (date.value && here) r = await request({ t: "history-from", netId: here.netId, bufId: here.id, time: new Date(date.value + "T00:00").getTime() });
	} else if (q.value.trim()) return search(mine, b);
	if (asked !== mode.value || mine !== runs) return; // you've moved to another tab, or typed more, meanwhile
	results.value = asked === "mentions" && rule.value ? (r?.results || []).filter((x) => mentionMatches(rule.value, x, arg.exceptions)) : r?.results || [];
	more.value = asked === "links" && !!r?.more;
	partial.value = "";
	busy.value = false;
}
// What was said and who said it are asked for separately, so the quicker answer shows without waiting for the other.
// Each comes in pages, newest first: `next` is where its next page starts, `from` how far back it has got.
let parts = [];
let older = () => {};
async function search(mine, b) {
	const found = [];
	const seen = new Set();
	const query = q.value; // pages go on with these words, whatever is being typed by then
	const current = () => mode.value === "search" && mine === runs;
	parts = ["text", "names"].map((part) => ({ part, next: null, from: -Infinity, complete: true }));
	const ask = async (p) => {
		const r = await request({ t: "search", part: p.part, run: mine, before: p.next, query, netId: b?.netId, bufId: b?.id });
		if (!current()) return;
		p.complete = !!r && r.complete !== false;
		if (!r) return; // no answer: the same page can be asked for again
		p.next = r.next || null;
		for (const x of r.results || []) {
			if (!seen.has(x.netId + x.msg.id)) found.push(x);
			seen.add(x.netId + x.msg.id);
		}
		if (r.results?.length) p.from = r.results[r.results.length - 1].msg.time;
		// Only as far back as both have got: what one still has to give would otherwise appear in between later
		const edge = Math.max(...parts.map((x) => (x.next ? x.from : -Infinity)));
		results.value = found.filter((x) => x.msg.time >= edge).sort((x, y) => y.msg.time - x.msg.time);
	};
	const settle = () => {
		if (!current()) return;
		partial.value = (parts.find((p) => !p.complete) || { part: "" }).part;
		more.value = parts.some((p) => p.next);
		busy.value = false;
	};
	older = async () => {
		const waiting = parts.filter((p) => p.next).sort((x, y) => (x.from < y.from ? 1 : -1));
		if (waiting.length) await ask(waiting[0]);
		settle();
	};
	partial.value = "";
	more.value = false;
	await Promise.all(parts.map(ask));
	settle();
}
function onInput() {
	clearTimeout(timer);
	timer = setTimeout(run, 250);
}
function show(m) {
	mode.value = m;
	results.value = [];
	more.value = false;
	partial.value = "";
	if (m === "search") focusBox();
	if (m !== "search" || q.value) run();
}
onMounted(() => mode.value !== "search" && run());
const linksIn = (r) => extractUrls(r.msg.text);
// Links tab: one tile per link, grouped by day (newest first, as the server sends them).
const linkDays = computed(() => {
	if (mode.value !== "links") return [];
	const days = [];
	for (const r of results.value) {
		const d = new Date(r.msg.time);
		const key = d.toDateString();
		let day = days[days.length - 1];
		if (!day || day.key !== key) days.push((day = { key, label: dayLabel(d), tiles: [] }));
		const buf = state.buffers[r.bufId];
		const gate = !!buf && buf.type === "query" && !r.msg.self && !trustedDM(buf);
		for (const u of linksIn(r)) day.tiles.push({ id: r.msg.id + u, url: u, r, gate });
	}
	return days;
});
function dayLabel(d) {
	const today = new Date();
	const y = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
	if (d.toDateString() === today.toDateString()) return t("Today");
	if (d.toDateString() === y.toDateString()) return t("Yesterday");
	return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const gridEl = ref(null);
function zoom({ src, href, el }, r) {
	const tiles = [...(gridEl.value?.querySelectorAll(".tile.pic") || [])];
	state.ui.lightboxList = tiles.map((x) => ({ src: x.dataset.src, href: x.dataset.href, nick: x.dataset.nick }));
	state.ui.lightboxIndex = Math.max(0, tiles.indexOf(el));
	state.ui.lightboxAvatar = false;
	state.ui.lightboxHref = href;
	state.ui.lightboxNick = r.msg.nick || "";
	state.ui.lightbox = src;
}
async function unsave(r) {
	await request({ t: "save-message", netId: r.netId, bufId: r.bufId, msgid: r.msg.id, on: false });
	results.value = results.value.filter((x) => x !== r);
}

async function open(r) {
	if (!state.buffers[r.bufId]) return;
	setActive(r.bufId);
	closeModal();
	// Load messages around the result so it can be shown in context
	const res = await request({ t: "context", netId: r.netId, bufId: r.bufId, time: r.msg.time });
	if (res?.messages) {
		const list = state.messages[r.bufId] || (state.messages[r.bufId] = []);
		const ids = new Set(list.map((m) => m.id));
		list.push(...res.messages.filter((m) => !ids.has(m.id)));
		list.sort((a, b) => a.time - b.time);
	}
	setTimeout(() => {
		const el = document.querySelector(`[data-id="${CSS.escape(r.msg.id)}"]`);
		el?.scrollIntoView({ block: "center" });
		el?.classList.add("flash");
	}, 120);
}

// "gline" also finds "G-Line", and the other way round
function pattern(w) {
	const p = /^(\p{L})-?([\p{L}\p{N}]{3,})$/u.exec(w);
	return p ? `${p[1]}[-\u2010\u2011\u2013]?${p[2]}` : w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function highlight(text) {
	const plain = stripFormatting(text);
	const words = q.value.replace(/from:\S+/, "").trim().split(/\s+/).filter(Boolean);
	if (!words.length) return [{ t: plain }];
	const re = new RegExp(`(${words.map(pattern).join("|")})`, "gi");
	return plain.split(re).map((t, i) => ({ t, m: i % 2 === 1 }));
}
</script>

<template>
	<div class="backdrop" style="place-items: start center; padding-top: 8vh" @mousedown.self="closeModal">
		<div class="modal wide" style="height: auto; max-height: 80vh">
			<div class="modal-head">
				<div class="seg" style="flex-wrap: wrap">
					<button :class="{ on: mode === 'search' }" @click="show('search')">{{ $t("Search") }}</button>
					<button :class="{ on: mode === 'mentions' }" @click="show('mentions')"><Icon name="at" :size="14" /> {{ $t("Mentions") }}</button>
					<button v-if="!state.guest" :class="{ on: mode === 'saved' }" @click="show('saved')">{{ $t("Saved") }}</button>
					<button :class="{ on: mode === 'links' }" @click="show('links')">{{ $t("Links") }}</button>
					<button v-if="arg.bufId" :class="{ on: mode === 'date' }" @click="show('date')">{{ $t("Date") }}</button>
				</div>
				<input v-if="mode === 'search'" ref="box" v-model="q" class="input grow" :placeholder="$t('Search messages…  (from:nick supported)')" @input="onInput" @keydown.enter="run" />
				<input v-else-if="mode === 'date'" v-model="date" type="date" class="input grow" :aria-label="$t('Date')" @change="run" />
				<div v-else-if="mode === 'mentions' && rule" class="grow muted row" style="gap: 0.4em">
					{{ $t("Mentions matching") }} <span class="chip">{{ rule.pattern }}<button :title="$t('Show all mentions')" @click="rule = null; run()">×</button></span>
				</div>
				<div v-else class="grow muted">{{ mode === "mentions" ? $t("Messages that highlighted you") : mode === "saved" ? $t("Messages you saved") : $t("Links and files, newest first") }}</div>
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div v-if="(mode === 'search' || mode === 'links') && arg.bufId" style="padding: 0.4em 1.2em; border-bottom: 1px solid var(--border)">
				<label class="row" style="font-size: 0.88em"><input type="checkbox" class="switch" :checked="!!scopeBuf" @change="scopeBuf = $event.target.checked ? arg.bufId : null; run()" /> {{ $t("Only in {name}", { name: state.buffers[arg.bufId]?.name }) }}</label>
			</div>
			<div class="modal-body" style="padding: 0.4em 0" @scroll.passive="onScroll">
				<div v-if="busy" class="muted" style="padding: 1em 1.2em">{{ $t("Searching…") }}</div>
				<div v-else-if="!results.length && !more && (mode === 'date' ? date : mode !== 'search' || q)" class="muted" style="padding: 1em 1.2em">{{ $t("No results.") }}</div>
				<div v-if="partial && !busy" class="muted" style="padding: 0.6em 1.2em">{{ partial === "names" ? $t("The messages were searched in full, but looking up people with that name took too long, so some of what they said may be missing.") : $t("This search took too long, so older messages may be missing. Try a more exact word.") }}</div>
				<div v-if="mode === 'links' && !busy" ref="gridEl" style="padding: 0 1.2em 1em">
					<template v-for="day in linkDays" :key="day.key">
						<div class="section-label" style="margin: 0.9em 0 0.5em">{{ day.label }}</div>
						<div class="link-grid">
							<LinkTile v-for="x in day.tiles" :key="x.id" :url="x.url" :nick="x.r.msg.nick || ''" :time="x.r.msg.time" :gate="x.gate" :data-href="x.url" :data-nick="x.r.msg.nick || ''" @zoom="zoom($event, x.r)" @jump="open(x.r)" />
						</div>
					</template>
					<div v-if="more" class="muted" style="padding: 1em 0; text-align: center">
						<button class="btn sm" :disabled="loadingMore" @click="loadMore">{{ loadingMore ? $t("Loading…") : $t("Load older") }}</button>
					</div>
				</div>
				<div v-for="r in mode === 'links' ? [] : results" :key="r.netId + r.msg.id" class="msg first" style="cursor: pointer" @click="open(r)">
					<div class="gutter"><Avatar :nick="r.msg.nick || '?'" :size="36" /></div>
					<div class="msg-head">
						<span class="msg-nick" :style="{ color: nickColor(r.msg.nick || '') }">{{ r.msg.nick }}</span>
						<span class="chip">{{ r.buffer }}</span>
						<span class="faint" style="font-size: 0.75em">{{ r.network }}</span>
						<span class="msg-time">{{ formatFull(r.msg.time) }}</span>
						<button v-if="mode === 'saved'" class="icon-btn" :title="$t('Remove from saved')" @click.stop="unsave(r)"><Icon name="x" :size="13" /></button>
					</div>
					<div v-if="mode === 'links'" class="msg-text">
						<a v-for="u in linksIn(r)" :key="u" :href="u" target="_blank" rel="noopener noreferrer nofollow" style="display: block; overflow-wrap: anywhere" @click.stop>{{ u }}</a>
					</div>
					<div v-else class="msg-text"><template v-for="(p, i) in highlight(r.msg.text)" :key="i"><mark v-if="p.m" style="background: color-mix(in srgb, var(--accent) 35%, transparent); color: inherit; border-radius: 3px">{{ p.t }}</mark><template v-else>{{ p.t }}</template></template></div>
				</div>
				<div v-if="mode === 'search' && more && !busy" class="muted" style="padding: 1em 0; text-align: center">
					<button class="btn sm" :disabled="loadingMore" @click="loadMore">{{ loadingMore ? $t("Loading…") : $t("Load older") }}</button>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
.link-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
</style>
