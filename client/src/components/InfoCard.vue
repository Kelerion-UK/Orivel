<script setup>
// A reply that is really a list of "Key: value" lines (e.g. from a services add-on, see server/addons.js),
// shown as one card in the style of the WHOIS card: { title, kicker, rows: [{ label, value, note }] }.
import RichText from "./RichText.vue";
defineProps({ c: Object, netId: String });
</script>

<template>
	<div class="whois-card">
		<div class="wc-head">
			<div class="wc-title">
				<b class="wc-nick"><RichText :text="c.title || ''" :net-id="netId" /></b>
				<span v-if="c.kicker" class="wc-mask">{{ c.kicker }}</span>
			</div>
		</div>
		<dl class="wc-rows">
			<template v-for="(r, i) in c.rows" :key="i">
				<dt>{{ r.label }}</dt>
				<dd><RichText :text="r.value" :net-id="netId" /><span v-if="r.note" class="wc-mask"> · {{ r.note }}</span></dd>
			</template>
		</dl>
	</div>
</template>
