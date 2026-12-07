<script setup>
import { computed, ref } from "vue";
import { state, getUser, openUserMenu, hoverCard, hoverCardLeave } from "../store.js";
import { fold, nickColor, nickStyle } from "../lib/format.js";
import Avatar from "./Avatar.vue";

const props = defineProps({ buffer: Object });
const filter = ref("");

const net = computed(() => state.networks[props.buffer.netId]);
const prefixInfo = computed(() => {
	const raw = net.value?.isupport?.PREFIX || "(qaohv)~&@%+";
	const m = /^\(([^)]*)\)(.*)$/.exec(raw);
	const list = m ? [...m[1]].map((mode, i) => ({ mode, symbol: m[2][i] })) : [];
	// Always know the standard ranks, in rank order, even if PREFIX wasn't received.
	for (const [mode, symbol] of [["q", "~"], ["a", "&"], ["o", "@"], ["h", "%"], ["v", "+"]]) if (!list.some((x) => x.mode === mode)) list.push({ mode, symbol });
	return list;
});
// Highest first, like other IRC clients: ~ Owners, & Admins, @ Operators, % Half-ops, + Voiced, then everyone else.
const RANK_NAMES = { q: /* i18n */ "Owners", a: /* i18n */ "Admins", o: /* i18n */ "Operators", h: /* i18n */ "Half-ops", v: /* i18n */ "Voiced" };

const groups = computed(() => {
	const mem = state.members[props.buffer.id] || {};
	const q = fold(filter.value);
	const list = Object.entries(mem)
		.map(([k, modes]) => ({ key: k, modes, user: getUser(props.buffer.netId, k) || { nick: k } }))
		.filter((m) => !q || fold(m.user.nick).includes(q) || fold(m.user.meta?.["display-name"] || "").includes(q));
	const order = prefixInfo.value.map((p) => p.mode);
	const byGroup = new Map();
	for (const m of list) {
		const top = order.find((mode) => m.modes.includes(mode)) || "";
		const g = m.user.bot ? "bot" : top;
		if (!byGroup.has(g)) byGroup.set(g, []);
		byGroup.get(g).push(m);
	}
	// Owners, Admins, Operators, then Bots, then Half-ops, Voiced, Users.
	const opIdx = order.indexOf("o");
	const ranks = order.filter((k) => byGroup.has(k));
	const above = ranks.filter((k) => order.indexOf(k) <= opIdx);
	const below = ranks.filter((k) => order.indexOf(k) > opIdx);
	const keys = [...above, ...(byGroup.has("bot") ? ["bot"] : []), ...below, ...(byGroup.has("") ? [""] : [])];
	return keys.map((k) => ({
		key: k,
		label: k === "bot" ? /* i18n */ "Bots" : k === "" ? /* i18n */ "Users" : RANK_NAMES[k] || `+${k}`,
		symbol: prefixInfo.value.find((p) => p.mode === k)?.symbol || "",
		members: byGroup.get(k).sort((a, b) => (!!a.user.away - !!b.user.away) || a.user.nick.localeCompare(b.user.nick, undefined, { sensitivity: "base" })),
	}));
});
const total = computed(() => Object.keys(state.members[props.buffer.id] || {}).length);
const shown = ref(300);

function open(e, nick) {
	// A click "pins" the card (it stays until you click elsewhere)
	const r = e.currentTarget.getBoundingClientRect();
	state.ui.userCard = { netId: props.buffer.netId, nick, x: r.left - 330, y: r.top - 8 };
}
function enter(e, nick) {
	hoverCard(props.buffer.netId, nick, e.currentTarget.getBoundingClientRect());
}
</script>

<template>
	<aside class="members">
		<div style="padding: 0.7em 0.7em 0.2em">
			<input v-model="filter" class="input" :placeholder="$t('Filter {n} members', { n: total })" style="font-size: 0.88em; padding: 0.4em 0.6em" />
		</div>
		<template v-for="g in groups" :key="g.key">
			<div class="member-group">{{ $t(g.label) }} — {{ g.members.length }}</div>
			<div
				v-for="m in g.members.slice(0, shown)"
				:key="m.key"
				class="member"
				:class="{ away: m.user.away }"
				:title="m.user.away ? $t('Away: ') + m.user.away : m.user.realname || ''"
				@click="open($event, m.user.nick)"
				@contextmenu="openUserMenu($event, buffer.netId, m.user.nick, buffer.id)"
				@mouseenter="enter($event, m.user.nick)"
				@mouseleave="hoverCardLeave"
			>
				<Avatar :nick="m.user.nick" :user="m.user" :size="30" presence />
				<div class="m-name">
					<b :style="nickStyle(m.user.nick, m.user.meta?.color)">
						<span v-if="g.symbol" class="prefix">{{ g.symbol }}</span>{{ (state.prefs.showDisplayNames && m.user.meta?.["display-name"]) || m.user.nick }}
					</b>
					<span v-if="m.user.oper" class="chip" style="display: inline; font-size: 0.62em; margin-left: 0.3em; vertical-align: 0.1em" :title="$t('IRC operator')">{{ $t("oper") }}</span>
					<span v-if="m.user.meta?.status">{{ m.user.meta.status }}</span>
					<span v-else-if="state.prefs.showDisplayNames && m.user.meta?.['display-name']">{{ m.user.nick }}</span>
					<span v-else-if="m.user.account && m.user.account !== m.user.nick">{{ m.user.account }}</span>
				</div>
			</div>
		</template>
		<div v-if="groups.some((g) => g.members.length > shown)" style="padding: 0.6em; text-align: center">
			<button class="btn sm" @click="shown += 500">{{ $t("Show more") }}</button>
		</div>
	</aside>
</template>
