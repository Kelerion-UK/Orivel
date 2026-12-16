<script setup>
import { computed } from "vue";
import { renderModel, styleFor, findIPs, fold, stripFormatting } from "../lib/format.js";
import { hasEmoji, splitEmoji } from "../lib/emoji.js";
import { addons, addonNicks, addonChannelExtra, addonPromptExtra, withAddonNicks } from "../lib/addons.js";
import { state, setActive, openMedia, isImageUrl, openUserMenu, openIrcLink } from "../store.js";

// sender/bufferName: who sent this line and where (for optional add-ons, lib/addons.js)
const props = defineProps({ text: { type: String, default: "" }, netId: String, nick: String, sender: String, bufferName: String });

// IRC operators: IP addresses link to a lookup site (Network settings; empty = off)
const ipLookup = computed(() => {
	const net = state.networks[props.netId];
	const tpl = net?.config?.ipLookupUrl ?? "https://ipinfo.io/{ip}";
	return tpl && net?.oper ? tpl : null;
});
function withIPs(segs) {
	if (!ipLookup.value) return segs;
	const out = [];
	for (const s of segs) {
		if (s.type !== "text") {
			out.push(s);
			continue;
		}
		let last = 0;
		for (const { index, ip } of findIPs(s.text)) {
			if (index < last) continue;
			if (index > last) out.push({ ...s, text: s.text.slice(last, index) });
			out.push({ ...s, type: "ip", text: ip, href: ipLookup.value.replace("{ip}", ip) });
			last = index + ip.length;
		}
		if (last < s.text.length) out.push({ ...s, text: s.text.slice(last) });
	}
	return out;
}

// Channels you're already in just open; anything else asks before joining
function clickChannel(e, name) {
	const open = Object.values(state.buffers).find((b) => b.netId === props.netId && b.type === "channel" && b.joined && fold(b.name) === fold(name));
	if (open) return setActive(open.id);
	const extra = addons.length ? addonPromptExtra() : null; // add-on buttons, if any (none in a plain install)
	state.ui.chanPrompt = { netId: props.netId, name, x: e.clientX, y: e.clientY, ...(extra ? { extra } : {}) };
}

// Right-click on a #channel: the same prompt as a left-click, wherever an add-on has buttons for it (the line's own
// options first, else the prompt's), so it doesn't depend on who posted the line. None in a plain install.
function channelMenu(e, name) {
	const extra = !addons.length ? null : (props.sender && addonChannelExtra({ text: stripFormatting(props.text), sender: props.sender, bufferName: props.bufferName })) || addonPromptExtra();
	if (!extra) return;
	e.preventDefault();
	e.stopPropagation();
	state.ui.chanPrompt = { netId: props.netId, name, x: e.clientX, y: e.clientY, extra };
}

// Emoji become their own pieces so hovering one shows its name (lib/tooltip.js, data-emoji)
function withEmoji(segs) {
	const out = [];
	for (const s of segs) {
		if (s.type !== "text" || !hasEmoji(s.text)) {
			out.push(s);
			continue;
		}
		for (const p of splitEmoji(s.text)) out.push(p.emoji ? { ...s, type: "emoji", text: p.text } : { ...s, text: p.text });
	}
	return out;
}

// Nicks that installation add-ons mark in this line get a nick menu (lib/addons.js; none in a plain install)
const addonMarks = computed(() => (addons.length && props.sender ? addonNicks({ text: stripFormatting(props.text), sender: props.sender, bufferName: props.bufferName }) : []));
const segments = computed(() => withEmoji(withAddonNicks(nickSegments(), addonMarks.value)));
function addonNickMenu(e, s) {
	openUserMenu(e, props.netId, s.text, undefined, s.extra);
}
function addonNickCard(e, s) {
	state.ui.userCard = { netId: props.netId, nick: s.text, x: e.clientX, y: e.clientY };
}
function nickSegments() {
	const segs = withIPs(renderModel(props.text));
	if (!props.nick) return segs;
	// highlight our own nick in text
	const re = new RegExp(`(^|[^\\w])(${props.nick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[^\\w])`, "gi");
	const out = [];
	for (const s of segs) {
		if (s.type !== "text") {
			out.push(s);
			continue;
		}
		let last = 0;
		let m;
		re.lastIndex = 0;
		while ((m = re.exec(s.text))) {
			const start = m.index + m[1].length;
			if (start > last) out.push({ ...s, text: s.text.slice(last, start) });
			out.push({ ...s, type: "mention", text: m[2] });
			last = start + m[2].length;
		}
		if (last < s.text.length) out.push({ ...s, text: s.text.slice(last) });
	}
	return out;
}

// Without link previews (the public chat: they'd be fetched from the server's address) a link to an
// image opens it in the media popup, loaded by the browser as a new tab would, instead of a new tab.
// With previews on, the preview below is what opens it, so links are left alone (no double entries).
// Ctrl/Cmd/Shift/middle-click still open it in a tab.
const inlineImage = (href) => !state.server?.prefetch && isImageUrl(href);
function openImageLink(e, href) {
	if (/^ircs?:/i.test(href)) {
		e.preventDefault();
		return openIrcLink(href, e.clientX, e.clientY);
	}
	if (!inlineImage(href) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
	e.preventDefault();
	openMedia(href, href, e.currentTarget);
}
</script>

<template>
	<template v-for="(s, i) in segments" :key="i"
		><code v-if="s.type === 'code'" class="msg-code" :class="{ block: s.block }" :style="styleFor(s.style)">{{ s.text }}</code
		><a v-else-if="s.type === 'url'" :href="s.href" target="_blank" rel="noopener noreferrer nofollow" :style="styleFor(s.style)" :data-lb-src="inlineImage(s.href) ? s.href : null" :data-lb-href="inlineImage(s.href) ? s.href : null" @click="openImageLink($event, s.href)">{{ s.text }}</a
		><a v-else-if="s.type === 'ip'" class="ip-link" :href="s.href" target="_blank" rel="noopener noreferrer nofollow" :title="$t('Look up {ip}', { ip: s.text })" :style="styleFor(s.style)">{{ s.text }}</a
		><span v-else-if="s.type === 'channel'" class="channel-link" :style="styleFor(s.style)" @click="clickChannel($event, s.text)" @contextmenu="channelMenu($event, s.text)">{{ s.text }}</span
		><span v-else-if="s.type === 'mention'" class="mention">{{ s.text }}</span
		><span v-else-if="s.type === 'addon-nick'" class="msg-nick addon-nick" :style="styleFor(s.style)" @click.stop="addonNickCard($event, s)" @contextmenu="addonNickMenu($event, s)">{{ s.text }}</span
		><span v-else-if="s.type === 'emoji'" class="emo" :data-emoji="s.text" :style="styleFor(s.style)">{{ s.text }}</span
		><span v-else-if="styleFor(s.style)" :style="styleFor(s.style)">{{ s.text }}</span
		><template v-else>{{ s.text }}</template></template
	>
</template>

<style scoped>
.msg-code { font-family: var(--font-mono); font-size: 0.92em; background: var(--code-bg); border-radius: 4px; padding: 0 0.25em; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg-code.block { display: block; padding: 0.5em 0.7em; margin: 0.25em 0; max-height: 24em; overflow: auto; }
</style>
