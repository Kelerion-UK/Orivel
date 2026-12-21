<script setup>
// Friends (lib/friends.js) in the sidebar, under the notify list: who's around, and requests waiting.
// Not there at all without a friend or a request to answer; the first one starts from the nick menu.
import { computed } from "vue";
import { getUser, openModal, openQuery, openUserMenu } from "../store.js";
import { customNickColor } from "../lib/format.js";
import Avatar from "./Avatar.vue";
import Icon from "./Icon.vue";

const props = defineProps({ net: Object, collapsed: Function, toggle: Function });
const data = computed(() => props.net.addons?.friends || null);
const rank = { on: 0, away: 1, off: 2 };
const people = computed(() => [...(data.value?.friends || [])].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })));
const online = computed(() => people.value.filter((p) => p.state !== "off").length);
const shut = computed(() => props.collapsed("Friends"));
const open = () => openModal("addon:friends", { netId: props.net.id });
</script>

<template>
	<template v-if="people.length || data?.in.length">
		<div class="section-label row sec-head" :title="shut ? $t('Show friends') : $t('Hide friends')" @click="toggle('Friends')">
			<Icon name="chevron-down" :size="12" class="sec-chev" :class="{ shut }" />
			<span class="grow">{{ people.length ? $t("Friends · {online}/{total} online", { online, total: people.length }) : $t("Friends") }}</span>
			<span v-if="shut && data.in.length" class="count hl" :title="$t('Friend requests')">{{ data.in.length }}</span>
			<button v-if="!shut" class="btn ghost sm dm-close" style="padding: 0 0.4em; font-size: 0.95em; text-transform: none; letter-spacing: 0" :title="$t('Add or remove friends, answer requests')" @click.stop="open">{{ $t("Manage…") }}</button>
		</div>
		<template v-if="!shut">
			<div v-if="data.in.length" class="buf-item unread" :title="$t('Answer friend requests')" @click="open">
				<span class="chan-icon"><Icon name="users" :size="14" /></span>
				<span class="name">{{ data.in.length === 1 ? $t("{nick} asked to be friends", { nick: data.in[0].name }) : $t("Friend requests") }}</span>
				<span class="count hl">{{ data.in.length }}</span>
			</div>
			<div
				v-for="p in people"
				:key="p.name"
				class="buf-item notify-item"
				:class="{ offline: p.state === 'off' }"
				:title="p.state === 'on' ? $t('{nick} is online — click to message', { nick: p.nick }) : p.state === 'away' ? $t('{nick} is away — click to message', { nick: p.nick }) : $t('{nick} is offline — message them anyway', { nick: p.nick })"
				@click="openQuery(net.id, p.nick)"
				@contextmenu.prevent="openUserMenu($event, net.id, p.nick, null)"
			>
				<Avatar :nick="p.nick" :user="{ ...(getUser(net.id, p.nick) || { nick: p.nick }), online: p.state !== 'off', away: p.state === 'away' }" :size="24" presence />
				<span class="name" :style="customNickColor(p.nick) ? { color: customNickColor(p.nick) } : null">{{ p.name }}</span>
				<span v-if="p.state === 'away'" class="faint" style="font-size: 0.8em; flex: none">{{ $t("away") }}</span>
			</div>
		</template>
	</template>
</template>
