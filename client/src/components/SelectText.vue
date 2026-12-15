<script setup>
// A message's text where the phone's own press-and-drag selection works: pressing on a message opens its
// menu instead (Message.vue), so there's no other way to copy part of one on a touch screen.
import { t } from "../lib/i18n.js";
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { state, toast } from "../store.js";
import Icon from "./Icon.vue";

const box = ref(null);
const close = () => (state.ui.selectText = null);
const onKey = (e) => e.key === "Escape" && close();
onMounted(() => {
	document.addEventListener("keydown", onKey);
	// Fit the box to the text, so it reads like the message rather than a form field
	nextTick(() => {
		const el = box.value;
		if (el) el.style.height = Math.min(el.scrollHeight + 2, window.innerHeight * 0.6) + "px";
	});
});
onBeforeUnmount(() => document.removeEventListener("keydown", onKey));
function copySelected() {
	const el = box.value;
	const part = el && el.selectionEnd > el.selectionStart ? el.value.slice(el.selectionStart, el.selectionEnd) : el?.value || "";
	navigator.clipboard?.writeText(part);
	toast(el && el.selectionEnd > el.selectionStart ? t("Copied the selected text") : t("Copied"));
	close();
}
</script>

<template>
	<div class="backdrop" @mousedown.self="close" @touchstart.self.passive="close">
		<div class="modal select-text" role="dialog" :aria-label="$t('Select text')">
			<div class="modal-head">
				<h2>{{ $t("Select text") }}</h2>
				<button type="button" class="icon-btn" :title="$t('Close')" @click="close"><Icon name="x" /></button>
			</div>
			<div class="modal-body">
				<p class="hint" style="margin: 0 0 0.6em">{{ $t("Press and drag to select part of it, then copy.") }}</p>
				<textarea ref="box" class="input select-text-box" readonly :value="state.ui.selectText.text"></textarea>
			</div>
			<div class="modal-foot">
				<button type="button" class="btn" @click="close">{{ $t("Close") }}</button>
				<button type="button" class="btn primary" @mousedown.prevent @click="copySelected">{{ $t("Copy") }}</button>
			</div>
		</div>
	</div>
</template>

<style>
.select-text { width: min(520px, 100%); }
.select-text-box { width: 100%; box-sizing: border-box; resize: none; min-height: 4em; font: inherit; line-height: 1.5; -webkit-user-select: text; user-select: text; }
</style>
