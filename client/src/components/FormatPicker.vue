<script setup>
// The colour and style panel by the message box (mIRC formatting): works on a phone too.
import { ref } from "vue";
import { IRC_COLORS } from "../lib/format.js";
import { COLOR_NAMES, FORMAT, colorCode, textOn } from "../lib/compose-format.js";
import Icon from "./Icon.vue";

const emit = defineEmits(["format"]);
const target = ref("text"); // which colour a tap sets: "text" or "background"
const lastFg = ref(null);

function pickColor(n) {
	if (target.value === "text") {
		lastFg.value = n;
		emit("format", { open: colorCode(n), close: "\x03" });
	} else emit("format", { open: colorCode(lastFg.value ?? textOn(n), n), close: "\x03" });
}
const style = (key) => emit("format", { open: FORMAT[key], close: FORMAT[key] });
</script>

<template>
	<div class="popover fmt-picker" @click.stop>
		<div class="fmt-row">
			<button class="icon-btn" :title="$t('Bold (Ctrl+B)')" @click="style('bold')"><Icon name="bold" :size="16" /></button>
			<button class="icon-btn" :title="$t('Italic (Ctrl+I)')" @click="style('italic')"><Icon name="italic" :size="16" /></button>
			<button class="icon-btn" :title="$t('Underline (Ctrl+U)')" @click="style('underline')"><Icon name="underline" :size="16" /></button>
			<button class="btn sm" :title="$t('Plain text from here on: ends colours and styles')" @click="emit('format', { open: FORMAT.reset })">{{ $t("Plain") }}</button>
		</div>
		<div class="fmt-row" role="group" :aria-label="$t('Colour for')">
			<span class="faint">{{ $t("Colour for") }}</span>
			<button class="btn sm" :class="{ primary: target === 'text' }" @click="target = 'text'">{{ $t("Text") }}</button>
			<button class="btn sm" :class="{ primary: target === 'background' }" @click="target = 'background'">{{ $t("Background") }}</button>
		</div>
		<div class="fmt-grid">
			<button v-for="(name, n) in COLOR_NAMES" :key="n" class="fmt-swatch" :data-color="n" :style="{ background: IRC_COLORS[n] }" :title="$t(name)" :aria-label="$t(name)" @click="pickColor(n)" />
		</div>
		<p class="hint fmt-hint">{{ $t("Select text first to colour just that, or pick a colour and type.") }}</p>
	</div>
</template>

<style>
.fmt-picker { width: 280px; max-width: calc(100vw - 2em); box-sizing: border-box; padding: 0.5em; z-index: 40; }
.fmt-row { display: flex; align-items: center; gap: 0.25em; margin-bottom: 0.5em; }
.fmt-grid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; }
.fmt-swatch { height: 28px; border-radius: 6px; border: 1px solid var(--border, rgba(127, 127, 127, 0.4)); cursor: pointer; padding: 0; }
.fmt-hint { margin: 0.5em 0 0; font-size: 0.85em; }
.composer .format-preview .snippet { color: var(--text); }
</style>
