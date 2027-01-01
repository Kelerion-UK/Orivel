<script setup>
import { evKind, summaryParts, leaveReason } from "../lib/events.js";
import { t } from "../lib/i18n.js";
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { state, loadOlder, fillGap, scheduleMarkRead, openUserMenu, openChatMenu } from "../store.js";
import { fold, nickColor, nickStyle, stripFormatting } from "../lib/format.js";
import { formatTime, formatDay } from "../lib/time.js";
import Message from "./Message.vue";
import RichText from "./RichText.vue";
import WhoisCard from "./WhoisCard.vue";
import InfoCard from "./InfoCard.vue";

const props = defineProps({ buffer: { type: Object, required: true } });

/**
 * Copying messages gives chat lines with their time, like a log: "[13:27] <nick> text". The time
 * sits in a margin that can't be selected, so a plain copy lost it, and the names came out on
 * lines of their own. Only for selections across two or more messages: anything inside one message
 * (a word from its text, a line of a WHOIS card…) is a plain copy of exactly what was selected.
 */
function onCopy(e) {
	const sel = window.getSelection();
	if (!sel || sel.isCollapsed || !scroller.value || !e.clipboardData) return;
	const rows = [...scroller.value.querySelectorAll(".msg[data-id], .event-line")].filter((el) => sel.containsNode(el, true));
	if (rows.length < 2) return;
	const byId = new Map((state.messages[props.buffer.id] || []).map((m) => [m.id, m]));
	const flat = (el) => el.innerText.replace(/\s+/g, " ").trim();
	const lines = rows.map((el) => {
		if (el.classList.contains("event-line")) return (el.dataset.time ? `[${formatTime(Number(el.dataset.time))}] ` : "") + flat(el);
		const m = byId.get(el.dataset.id);
		if (!m) return flat(el);
		const ts = `[${formatTime(m.time)}] `;
		const text = m.redacted ? "(deleted)" : stripFormatting(m.text || "");
		if (m.type === "message") return `${ts}<${m.nick}> ${text}`;
		if (m.type === "action") return `${ts}* ${m.nick} ${text}`;
		if (m.type === "notice") return `${ts}-${m.nick}- ${text}`;
		return ts + (text || flat(el));
	});
	e.clipboardData.setData("text/plain", lines.join("\n"));
	e.preventDefault();
}
const scroller = ref(null);
const loading = ref(false);
const stick = ref(true);
const expanded = ref({});

const CHAT = new Set(["message", "action", "notice"]);
const CONDENSE = new Set(["join", "part", "quit", "nick"]);
const GROUP_MS = 5 * 60_000;

const messages = computed(() => state.messages[props.buffer.id] || []);
const unreadMarker = computed(() => state.unreadMarker[props.buffer.id] ?? props.buffer.lastRead);

const items = computed(() => {
	const out = [];
	let prev = null;
	let lastDay = null;
	let unreadPlaced = false;
	const hideEvents = !state.prefs.showEvents;
	// This runs on every new line, over up to 1,500 messages: a Date per message only where a day starts
	let dayStart = Infinity;
	let dayEnd = -Infinity;
	const gaps = state.gaps[props.buffer.id];
	let gap = null;
	for (const m of messages.value) {
		if (gaps?.has(m.id)) gap = m.id;
		if (hideEvents && CONDENSE.has(m.type)) continue;
		if (gap) {
			out.push({ kind: "gap", key: "g" + gap, id: gap });
			gap = null;
			prev = null;
		}
		let day = lastDay;
		if (!(m.time >= dayStart && m.time < dayEnd)) {
			const d = new Date(m.time);
			d.setHours(0, 0, 0, 0);
			dayStart = d.getTime();
			d.setDate(d.getDate() + 1);
			dayEnd = d.getTime();
			day = dayStart;
		}
		if (day !== lastDay) {
			out.push({ kind: "day", key: "d" + m.time, label: formatDay(m.time) });
			lastDay = day;
			prev = null;
		}
		if (!unreadPlaced && unreadMarker.value && m.time > unreadMarker.value && !m.self && CHAT.has(m.type) && props.buffer.type !== "server") {
			out.push({ kind: "unread", key: "unread" });
			unreadPlaced = true;
			prev = null;
		}
		if (CHAT.has(m.type)) {
			const first = !prev || prev.kind !== "msg" || fold(prev.msg.nick) !== fold(m.nick) || m.time - prev.msg.time > GROUP_MS || prev.msg.type !== m.type || !!m.replyTo;
			const item = { kind: "msg", key: m.id, msg: m, first };
			out.push(item);
			prev = item;
		} else if (CONDENSE.has(m.type) && state.prefs.condenseEvents) {
			if (prev?.kind === "events") prev.msgs.push(m);
			else {
				const item = { kind: "events", key: "e" + m.id, msgs: [m] };
				out.push(item);
				prev = item;
			}
		} else {
			const item = { kind: "event", key: m.id, msg: m };
			out.push(item);
			prev = item;
		}
	}
	return out;
});

// Only the newest rows are drawn; scrolling up draws more (then asks the server for older history).
// Drawing a whole window (up to 1,500 messages) made every switch between windows take a second or
// more, and a page that big made every layout slow (typing, new lines, resizing).
const PAGE = Math.max(50, Math.ceil((typeof innerHeight === "number" ? innerHeight : 900) / 16)); // a screenful of one-line rows, and some
const shown = ref(PAGE);
{
	// Opening at the "new messages" line: draw at least down from just above it.
	const u = items.value.findIndex((it) => it.kind === "unread");
	if (u >= 0) shown.value = Math.max(PAGE, items.value.length - u + 20);
}
const drawn = computed(() => (items.value.length > shown.value ? items.value.slice(items.value.length - shown.value) : items.value));
// Scrolled up reading: new rows at the bottom mustn't push the ones you're reading out of the drawn
// range (they'd jump), so the range grows with them. At the bottom it stays at its size.
watch(
	() => items.value.length,
	(n, old) => {
		if (!stick.value && !loading.value && n > old) shown.value += n - old;
	},
);

const ICONS = { notify: "🔔", join: "→", part: "←", quit: "⇠", kick: "⛔", nick: "✎", mode: "⚙", topic: "✦", invite: "✉", error: "!", info: "ℹ", ctcp: "↯", whois: "?", rename: "✎", motd: "" };

/**
 * An event line in pieces, so every nick in it can be clicked (profile) and right-clicked (menu):
 * both names in "a is now known as b", both in "a kicked b", not just the first.
 */
// An event as a translatable template and its values. {nick}, {target} and {newnick} are people.
function eventTemplate(m) {
	const reason = leaveReason(m.text);
	switch (m.type) {
		case "join":
			return m.account ? [/* i18n */ "{nick} joined (account {account})", { nick: m.nick, account: m.account }] : [/* i18n */ "{nick} joined", { nick: m.nick }];
		case "part":
			return reason ? [/* i18n */ "{nick} left ({reason})", { nick: m.nick, reason }] : [/* i18n */ "{nick} left", { nick: m.nick }];
		case "quit":
			return reason ? [/* i18n */ "{nick} quit ({reason})", { nick: m.nick, reason }] : [/* i18n */ "{nick} quit", { nick: m.nick }];
		case "kick":
			return m.text ? [/* i18n */ "{nick} kicked {target} ({reason})", { nick: m.nick, target: m.extra?.target, reason: m.text }] : [/* i18n */ "{nick} kicked {target}", { nick: m.nick, target: m.extra?.target }];
		case "nick":
			return [/* i18n */ "{nick} is now known as {newnick}", { nick: m.nick, newnick: m.text }];
		case "mode":
			return m.nick ? [/* i18n */ "{nick} set mode {mode}", { nick: m.nick, mode: m.text }] : [/* i18n */ "The server set mode {mode}", { mode: m.text }];
		case "topic":
			return [/* i18n */ "{nick} changed the topic to: {topic}", { nick: m.nick, topic: m.text }];
		case "rename":
			return m.text ? [/* i18n */ "Channel renamed from {from} to {to} ({reason})", { from: m.extra?.from, to: m.extra?.to, reason: m.text }] : [/* i18n */ "Channel renamed from {from} to {to}", { from: m.extra?.from, to: m.extra?.to }];
		default:
			return null;
	}
}
const PEOPLE = new Set(["nick", "target", "newnick"]);

/** An event line in pieces, so every nick in it can be clicked (profile) and right-clicked (menu). */
function eventParts(m) {
	const tpl = eventTemplate(m);
	if (!tpl) {
		const text = eventText(m);
		return m.nick && text.startsWith(m.nick) ? [{ n: m.nick }, { t: text.slice(m.nick.length) }] : [{ t: text }];
	}
	const [key, vars] = tpl;
	return t(key) // translated, placeholders still in it: split there, so word order can differ
		.split(/(\{\w+\})/)
		.filter(Boolean)
		.map((p) => {
			const k = /^\{(\w+)\}$/.exec(p)?.[1];
			if (!k || !(k in vars)) return { t: p };
			return PEOPLE.has(k) && vars[k] ? { n: vars[k] } : { t: String(vars[k] ?? "") };
		});
}

function eventText(m) {
	const tpl = eventTemplate(m);
	if (tpl) return t(tpl[0], tpl[1]);
	switch (m.type) {
		case "invite":
			return `${m.nick} ${m.text}`;
		case "ctcp":
			return `${m.nick}: ${m.text}`;
		default:
			return m.text;
	}
}

// ---------- scrolling ----------

function atBottom() {
	const el = scroller.value;
	return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 60;
}
function scrollToBottom() {
	const el = scroller.value;
	if (el) el.scrollTop = el.scrollHeight;
}

// "Following" the newest message stops only when *you* scroll up. Content growing underneath
// (an image or link preview finishing loading) used to look the same and showed "Jump to latest".
let lastTop = 0;
async function onScroll() {
	const el = scroller.value;
	if (!el) return; // a last scroll event as the list closes
	// The window changed size and the browser moved the scroll position to fit: not you scrolling
	if (viewH && el.clientHeight !== viewH) return keepBottom();
	gapBelow = el.scrollHeight - el.scrollTop - el.clientHeight;
	if (atBottom()) stick.value = true;
	else if (el.scrollTop < lastTop - 4) stick.value = false;
	const up = el.scrollTop < lastTop;
	lastTop = el.scrollTop;
	if (stick.value && state.focused && !document.hidden) scheduleMarkRead(props.buffer.id);
	if (!loading.value && !jumping) {
		const box = el.getBoundingClientRect();
		// Well before you reach it, so it's filled in by the time you do
		const ahead = box.height * 2;
		const gap = [...el.querySelectorAll(".gap-sep")].find((g) => {
			const y = g.getBoundingClientRect().top;
			return up ? y > box.top - ahead && y < box.bottom : y > box.top && y < box.bottom + ahead;
		});
		if (gap) return fill(gap.dataset.gap, up ? "before" : "after");
	}
	const more = items.value.length > shown.value;
	if (el.scrollTop < 200 && !loading.value && (more || state.hasMore[props.buffer.id] !== false)) {
		loading.value = true;
		const h = el.scrollHeight;
		const top = el.scrollTop;
		if (more) shown.value += PAGE; // already here, just not drawn yet
		else {
			const before = items.value.length;
			await loadOlder(props.buffer.id);
			shown.value += Math.max(0, items.value.length - before);
		}
		await nextTick();
		el.scrollTop = el.scrollHeight - h + top;
		loading.value = false;
	}
}

// Messages a jump left out, loaded as you reach them: from the side you come from, and what you're reading stays put
async function fill(id, dir) {
	if (loading.value) return;
	loading.value = true;
	stick.value = false;
	const el = scroller.value;
	const before = items.value.length;
	// The line to hold still: coming from above the first one on screen, from below the last
	let held = null;
	const topOf = (row) => row.getBoundingClientRect().top;
	await fillGap(props.buffer.id, id, dir, () => {
		const box = el.getBoundingClientRect();
		const seen = [...el.querySelectorAll("[data-id]")].filter((r) => topOf(r) < box.bottom && r.getBoundingClientRect().bottom > box.top);
		const row = dir === "before" ? seen.at(-1) : seen[0];
		if (row) held = { id: row.dataset.id, top: topOf(row) };
	});
	shown.value += Math.max(0, items.value.length - before);
	await nextTick();
	const row = held && el.querySelector(`[data-id="${CSS.escape(held.id)}"]`);
	if (row) el.scrollTop += topOf(row) - held.top;
	lastTop = el.scrollTop;
	loading.value = false;
}

// New message at the bottom (older history loaded at the top doesn't count)
watch(
	() => messages.value[messages.value.length - 1]?.id,
	async (id, prevId) => {
		if (!id || id === prevId) return;
		const last = messages.value[messages.value.length - 1];
		// Scrolled up to read? Stay put — "Jump to latest" (or scrolling down) brings you back.
		// Only something you sent yourself scrolls down from there.
		const follow = stick.value || last?.self;
		if (follow && shown.value > PAGE * 2) shown.value = PAGE; // back at the bottom: drop what was drawn for reading back
		await nextTick();
		if (follow) {
			scrollToBottom();
			stick.value = true;
			lastTop = scroller.value?.scrollTop || 0;
			if (state.focused && !document.hidden) scheduleMarkRead(props.buffer.id);
		}
	},
);
function jumpToLatest() {
	scrollToBottom();
	stick.value = true;
}

// keep bottom when previews/images load
let ro;
let roView;
let viewH = 0;
let gapBelow = 0; // how far above the newest line you're reading
function keepBottom() {
	const el = scroller.value;
	if (!el || el.clientHeight === viewH) return;
	viewH = el.clientHeight;
	if (stick.value) scrollToBottom();
	else el.scrollTop = el.scrollHeight - el.clientHeight - gapBelow;
	lastTop = el.scrollTop;
}
onMounted(async () => {
	// setActive() records where you'd read up to when you switch here, then marks the window read at
	// once; taking lastRead again now would be that new time, and the "New messages" line never showed.
	// Only a window that appears without being switched to (restored tiles at load) takes it here.
	if (!(props.buffer.id in state.unreadMarker)) state.unreadMarker[props.buffer.id] = props.buffer.lastRead;
	await nextTick();
	const marker = scroller.value?.querySelector(".unread-sep");
	// The line would be off screen at the bottom: open at it instead (only the newest rows are drawn,
	// so how far it is from the top of what's drawn says nothing)
	const sc = scroller.value;
	if (marker && sc.scrollHeight - marker.offsetTop > sc.clientHeight) marker.scrollIntoView({ block: "center" });
	else scrollToBottom();
	stick.value = atBottom();
	if (stick.value) scheduleMarkRead(props.buffer.id);
	ro = new ResizeObserver(() => {
		const el = scroller.value;
		if (stick.value) scrollToBottom();
		else if (el) gapBelow = el.scrollHeight - el.scrollTop - el.clientHeight; // new lines arrived below while you read
	});
	if (scroller.value?.firstElementChild) ro.observe(scroller.value.firstElementChild);
	// The window itself changed height (a phone's keyboard opening or closing, a pane resized): keep its bottom edge
	// where it was, so the newest lines, or the ones you were reading, don't end up behind the composer
	viewH = scroller.value?.clientHeight || 0;
	if (scroller.value) {
		roView = new ResizeObserver(keepBottom);
		roView.observe(scroller.value);
	}
	// If the screen isn't full, pull more history
	if (scroller.value && scroller.value.scrollHeight <= scroller.value.clientHeight) onScroll();
	window.addEventListener("focus", onFocus);
	takeJump();
});
onBeforeUnmount(() => {
	ro?.disconnect();
	roView?.disconnect();
	window.removeEventListener("focus", onFocus);
});
function onFocus() {
	if (atBottom()) scheduleMarkRead(props.buffer.id);
}

let jumping = false; // the scroll there isn't you reading: it fills in nothing on its way
async function jumpTo(id, { smooth = true } = {}) {
	// Not drawn yet (further back than the drawn rows): draw down from it first
	const i = items.value.findIndex((it) => it.key === id || it.msg?.id === id || it.msgs?.some((m) => m.id === id));
	if (i >= 0 && items.value.length - i > shown.value) {
		shown.value = items.value.length - i + 20;
		stick.value = false;
		await nextTick();
	}
	const el = scroller.value?.querySelector(`[data-id="${CSS.escape(id)}"]`);
	if (el) {
		jumping = true;
		setTimeout(() => (jumping = false), smooth ? 1000 : 100);
		el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
		if (!smooth) {
			stick.value = atBottom();
			lastTop = scroller.value.scrollTop;
		}
		el.classList.remove("flash");
		void el.offsetWidth;
		el.classList.add("flash");
	}
}
defineExpose({ jumpTo });
// Asked for from elsewhere (a search result): see jumpToMessage in store.js
async function takeJump() {
	const j = state.ui.jump;
	if (j?.bufId !== props.buffer.id || !scroller.value) return;
	state.ui.jump = null;
	stick.value = false; // not back to the newest line while this one is being drawn
	await nextTick();
	await jumpTo(j.id, { smooth: false });
}
watch(() => state.ui.jump, takeJump);

function openUser(e, nick) {
	state.ui.userCard = { netId: props.buffer.netId, nick, x: e.clientX, y: e.clientY };
}
// Selecting text on a join/leave line (to copy it) shouldn't also open or close it.
const textSelected = () => !!window.getSelection?.()?.toString();
</script>

<template>
	<div ref="scroller" class="msg-scroll" @scroll.passive="onScroll" @copy="onCopy" @contextmenu="openChatMenu($event, buffer.id)">
		<div>
			<div class="load-more">
				<template v-if="loading">{{ $t("Loading history…") }}</template>
				<template v-else-if="state.hasMore[buffer.id] === false">{{ $t("Beginning of {name}", { name: buffer.type === "server" ? $t("server log") : buffer.name }) }}</template>
			</div>
			<template v-for="it in drawn" :key="it.key">
				<div v-if="it.kind === 'day'" class="day-sep">{{ it.label }}</div>
				<div v-else-if="it.kind === 'unread'" class="unread-sep">{{ $t("New messages") }}</div>
				<div v-else-if="it.kind === 'gap'" class="gap-sep" :data-gap="it.id"><button class="btn sm" :disabled="loading" @click="fill(it.id, 'after')">{{ loading ? $t("Loading…") : $t("Load the messages in between") }}</button></div>
				<Message v-else-if="it.kind === 'msg'" :msg="it.msg" :first="it.first" :buffer="buffer" :data-id="it.msg.id" @jump="jumpTo" />
				<div v-else-if="it.kind === 'events'" class="event-line joinpart" :class="it.msgs.length === 1 ? 'ev-' + evKind(it.msgs[0]) : ['ev-group', 'ev-toggle']" :data-time="it.msgs[0].time" :title="it.msgs.length > 1 ? (expanded[it.key] ? $t('Click to collapse') : $t('Show each one with its time')) : null" @click="it.msgs.length > 1 && !textSelected() && (expanded[it.key] = !expanded[it.key])">
					<span class="ev-icon">{{ it.msgs.length === 1 ? ICONS[it.msgs[0].type] : "" }}</span>
					<span v-if="it.msgs.length === 1">
						<template v-for="(p, i) in eventParts(it.msgs[0])" :key="i"><span v-if="p.n" class="msg-nick" :style="nickStyle(p.n)" @click="openUser($event, p.n)" @contextmenu="openUserMenu($event, buffer.netId, p.n, buffer.id)">{{ p.n }}</span><template v-else>{{ p.t }}</template></template>
					</span>
					<!-- Several joins/leaves in a row: one coloured segment each (→ joined, ← left, ✎ renamed); click to list them with times -->
					<span v-else-if="!expanded[it.key]" class="ev-summary">
						<span v-for="seg in summaryParts(it.msgs)" :key="seg.kind" class="ev-seg" :class="'ev-' + seg.kind">
							<b class="ev-arrow">{{ seg.icon }}</b>
							<template v-for="(n, i) in seg.nicks" :key="n"><template v-if="i">{{ i === seg.nicks.length - 1 && !seg.more ? $t(" and ") : ", " }}</template><span class="msg-nick" :style="nickStyle(n)" @contextmenu.stop="openUserMenu($event, buffer.netId, n, buffer.id)">{{ n }}</span></template>
							<template v-if="seg.more"> {{ $t("and {n} more", { n: seg.more }) }}</template>
							{{ seg.verb }}
						</span>
					</span>
					<span v-else>
						<div v-for="m in it.msgs" :key="m.id" class="ev-row ev-seg" :class="'ev-' + evKind(m)">
							<b class="ev-arrow">{{ ICONS[m.type] }}</b>
							<span><template v-for="(p, i) in eventParts(m)" :key="i"><span v-if="p.n" class="msg-nick" :style="nickStyle(p.n)" @click.stop="openUser($event, p.n)" @contextmenu="openUserMenu($event, buffer.netId, p.n, buffer.id)">{{ p.n }}</span><template v-else>{{ p.t }}</template></template></span>
							<span class="ev-row-time">{{ formatTime(m.time) }}</span>
						</div>
					</span>
					<span class="msg-time">{{ formatTime(it.msgs[it.msgs.length - 1].time) }}</span>
				</div>
				<div v-else-if="it.msg.type === 'whois' && it.msg.extra?.nick" class="event-line whois-line" :data-id="it.msg.id">
					<WhoisCard :w="it.msg.extra" :net-id="buffer.netId" :time="it.msg.time" />
					<span class="msg-time">{{ formatTime(it.msg.time) }}</span>
				</div>
				<div v-else-if="it.msg.type === 'card' && it.msg.extra?.rows" class="event-line whois-line" :data-id="it.msg.id">
					<InfoCard :c="it.msg.extra" :net-id="buffer.netId" />
					<span class="msg-time">{{ formatTime(it.msg.time) }}</span>
				</div>
				<div v-else class="event-line" :class="[it.msg.type, ['join', 'part', 'quit'].includes(it.msg.type) ? 'joinpart ev-' + evKind(it.msg) : '']" :data-id="it.msg.id">
					<span class="ev-icon">{{ ICONS[it.msg.type] ?? "·" }}</span>
					<span class="msg-text"><RichText :text="eventText(it.msg)" :net-id="buffer.netId" /></span>
					<span class="msg-time">{{ formatTime(it.msg.time) }}</span>
				</div>
			</template>
		</div>
	</div>
	<button v-if="!stick" class="btn sm" style="position: absolute; right: 1.5em; bottom: 7.5em; z-index: 5; box-shadow: var(--shadow)" @click="jumpToLatest">{{ $t("↓ Jump to latest") }}</button>
</template>

<style>
.ev-toggle { cursor: pointer; }
</style>
