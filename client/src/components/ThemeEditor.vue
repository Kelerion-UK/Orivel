<script setup>
import { t as tr } from "../lib/i18n.js";
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { COLOR_VARS, FONT_UI, FONT_MONO, generatePalette, contrast, slugify, normalizeTheme, safeFont } from "../lib/themes.js";
import { previewTheme, toast, state } from "../store.js";
import { nickColor } from "../lib/format.js";
import Icon from "./Icon.vue";

const props = defineProps({ theme: Object, isNew: Boolean });
const emit = defineEmits(["save", "delete", "cancel"]);

const t = reactive(normalizeTheme(JSON.parse(JSON.stringify(props.theme))));
const hue = ref(260);
const groups = computed(() => {
	const g = {};
	for (const v of COLOR_VARS) (g[v.group] ||= []).push(v);
	return g;
});

// Live preview: the whole app re-themes as you edit.
watch(t, () => (previewTheme.theme = JSON.parse(JSON.stringify(t))), { deep: true, immediate: true });
onBeforeUnmount(() => (previewTheme.theme = null));

// colours may carry alpha (#rrggbbaa)
function base(hex) {
	return /^#[0-9a-f]{6}/i.test(hex) ? hex.slice(0, 7) : /^#[0-9a-f]{3}$/i.test(hex) ? "#" + [...hex.slice(1)].map((c) => c + c).join("") : "#000000";
}
function alpha(hex) {
	return /^#[0-9a-f]{8}$/i.test(hex) ? Math.round((parseInt(hex.slice(7, 9), 16) / 255) * 100) : 100;
}
// A colour that follows another shows that one until it's given its own.
const shown = (key) => t.colors[key] ?? t.colors[COLOR_VARS.find((v) => v.key === key)?.follows];
const sameAs = (v) => tr("Same as {colour}", { colour: tr(COLOR_VARS.find((x) => x.key === v.follows).label) });
function setColor(key, hex) {
	const a = alpha(shown(key));
	t.colors[key] = a < 100 ? hex + Math.round((a / 100) * 255).toString(16).padStart(2, "0") : hex;
}
function setAlpha(key, a) {
	const b = base(shown(key));
	t.colors[key] = a >= 100 ? b : b + Math.round((a / 100) * 255).toString(16).padStart(2, "0");
}
function setHex(key, v) {
	if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim())) t.colors[key] = v.trim();
}

// Fonts: a built-in choice, or "Custom" to name any font installed on this device. A theme imported
// with a font that isn't in the list opens in Custom, showing what it asks for.
const CUSTOM = "custom:"; // ":" never appears in a font value (safeFont), so it can't clash
const fontPick = reactive({ fontUi: false, fontMono: false });
const fontLists = { fontUi: FONT_UI, fontMono: FONT_MONO };
const fontChoice = (key) => (fontPick[key] || !fontLists[key].some((f) => f.value === t[key]) ? CUSTOM : t[key]);
function chooseFont(key, v) {
	fontPick[key] = v === CUSTOM;
	if (v !== CUSTOM) t[key] = v;
}
function setCustomFont(key, v) {
	const generic = key === "fontMono" ? "monospace" : "system-ui, sans-serif";
	// a bare name gets quoted and a fallback, so "Comic Sans MS" works as typed
	const val = v.includes(",") || /^["']/.test(v.trim()) ? v.trim() : v.trim() ? `"${v.trim()}", ${generic}` : "";
	if (safeFont(val, null)) t[key] = val;
	else toast(tr("Use font names only: letters, numbers, spaces, quotes and commas"), "error");
}

function generate() {
	Object.assign(t.colors, generatePalette(Number(hue.value), t.dark));
	for (const v of COLOR_VARS) if (v.follows) delete t.colors[v.key];
}

const warnings = computed(() => {
	const c = t.colors;
	const checks = [
		["text", "bg", /* i18n */ "Primary text on background", 4.5],
		["textMuted", "bg", /* i18n */ "Secondary text on background", 3],
		[c.sidebarText ? "sidebarText" : "text", "bgSidebar", /* i18n */ "Text on sidebar", 4.5],
		["accentText", "accent", /* i18n */ "Text on accent buttons", 3],
		["link", "bg", /* i18n */ "Links on background", 3],
		["text", "mentionBg", /* i18n */ "Text on mentions", 4.5],
	];
	return checks
		.map(([fg, bg, label, min]) => ({ label, ratio: contrast(base(c[fg]), base(c[bg])), min }))
		.filter((w) => w.ratio < w.min);
});

const SAMPLE_NICKS = ["alice", "bob", "carol", "dave", "eve", "mallory", "trent", "peggy"];

function save() {
	if (!t.name.trim()) return toast(tr("Give your theme a name"), "error");
	const out = JSON.parse(JSON.stringify(t));
	if (!out.id || props.isNew) out.id = "custom-" + slugify(out.name) + "-" + Date.now().toString(36).slice(-4);
	out.author = out.author || state.user;
	emit("save", out);
}

function exportJSON() {
	const out = { ...JSON.parse(JSON.stringify(t)), $schema: "orivel-theme/1" };
	delete out.id;
	const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" });
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = slugify(t.name) + ".orivel-theme.json";
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function copyJSON() {
	const out = { ...JSON.parse(JSON.stringify(t)) };
	delete out.id;
	navigator.clipboard?.writeText(JSON.stringify(out, null, 2));
	toast(tr("Theme JSON copied"));
}
const pasteBox = ref(false);
const pasted = ref("");
function applyPasted() {
	try {
		const j = JSON.parse(pasted.value);
		if (!j.colors) throw new Error(tr("Missing colors"));
		Object.assign(t, normalizeTheme({ ...j, id: t.id }));
		pasteBox.value = false;
	} catch (e) {
		toast(tr("Invalid theme JSON: ") + e.message, "error");
	}
}
function reset() {
	Object.assign(t, normalizeTheme(JSON.parse(JSON.stringify(props.theme))));
}
function askDelete() {
	if (confirm(tr("Delete this theme?"))) emit("delete", t.id);
}
</script>

<template>
	<div>
		<div class="row" style="margin-bottom: 1em; flex-wrap: wrap">
			<button class="btn sm ghost" @click="emit('cancel')">{{ $t("← Back") }}</button>
			<input v-model="t.name" class="input" style="max-width: 260px; font-weight: 700" :placeholder="$t('Theme name')" />
			<div class="seg">
				<button :class="{ on: t.dark }" @click="t.dark = true">{{ $t("Dark") }}</button>
				<button :class="{ on: !t.dark }" @click="t.dark = false">{{ $t("Light") }}</button>
			</div>
			<div class="grow"></div>
			<button class="btn sm" :title="$t('Copy JSON')" @click="copyJSON"><Icon name="copy" :size="14" /></button>
			<button class="btn sm" @click="pasteBox = !pasteBox">{{ $t("Paste JSON") }}</button>
			<button class="btn sm" :title="$t('Download this theme as a file to give to someone else')" @click="exportJSON"><Icon name="download" :size="14" /> {{ $t("Share file") }}</button>
			<button class="btn sm" @click="reset">{{ $t("Reset") }}</button>
			<button v-if="!isNew" class="btn sm danger" @click="askDelete">{{ $t("Delete") }}</button>
			<button class="btn sm primary" :title="$t('Saved to your Orivel account, so it\'s on all your devices')" @click="save"><Icon name="check" :size="14" /> {{ $t("Save to my account") }}</button>
		</div>
		<div v-if="pasteBox" class="field">
			<textarea v-model="pasted" class="textarea" placeholder='{"name": "…", "colors": {…}}'></textarea>
			<button class="btn sm" style="width: fit-content" @click="applyPasted">{{ $t("Apply") }}</button>
		</div>

		<div class="theme-editor-cols">
			<div>
				<div class="row" style="background: var(--bg-input); border: 1px solid var(--border); border-radius: var(--radius); padding: 0.7em; margin-bottom: 1em; flex-wrap: wrap">
					<Icon name="sparkles" />
					<b>{{ $t("Generate a palette") }}</b>
					<input v-model="hue" type="range" min="0" max="359" class="grow" :style="{ accentColor: `hsl(${hue} 80% 60%)` }" />
					<span :style="{ width: '22px', height: '22px', borderRadius: '6px', background: `hsl(${hue} 80% 60%)` }"></span>
					<button class="btn sm" @click="generate">{{ $t("Generate") }}</button>
				</div>
				<template v-for="(vars, g) in groups" :key="g">
					<h3 class="settings-h">{{ g }}</h3>
					<div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(min(230px, 100%), 1fr)); gap: 0.4em 1em">
						<div v-for="v in vars" :key="v.key" class="row" style="gap: 0.45em">
							<input type="color" :value="base(shown(v.key))" :title="v.label" style="width: 34px; height: 30px; border: 1px solid var(--border); border-radius: 6px; padding: 0; background: none; cursor: pointer; flex: none" @input="setColor(v.key, $event.target.value)" />
							<div class="grow">
								<div style="font-size: 0.8em; font-weight: 600">{{ $t(v.label) }}
									<button v-if="v.follows && t.colors[v.key]" class="btn sm ghost" style="padding: 0 0.3em; font-weight: 400" :title="sameAs(v)" :aria-label="sameAs(v)" @click="delete t.colors[v.key]">↺</button>
								</div>
								<div class="row" style="gap: 0.3em">
									<input class="input" :value="shown(v.key)" style="padding: 0.15em 0.4em; font-family: var(--font-mono); font-size: 0.75em" @change="setHex(v.key, $event.target.value)" />
									<input type="range" min="10" max="100" :value="alpha(shown(v.key))" :title="$t('Opacity')" style="width: 56px" @input="setAlpha(v.key, +$event.target.value)" />
								</div>
							</div>
						</div>
					</div>
				</template>
			</div>

			<div>
				<h3 class="settings-h">{{ $t("Shape & type") }}</h3>
				<div class="field"><label>{{ $t("Corner radius") }} — {{ t.radius }}px</label><input v-model.number="t.radius" type="range" min="0" max="22" /></div>
				<div class="field"><label>{{ $t("Text size") }} — {{ t.fontSize }}px</label><input v-model.number="t.fontSize" type="range" min="12" max="20" /></div>
				<div class="field"><label>{{ $t("Interface font") }}</label>
					<select class="select" :value="fontChoice('fontUi')" @change="chooseFont('fontUi', $event.target.value)">
						<option v-for="f in FONT_UI" :key="f.label" :value="f.value">{{ f.label }}</option>
						<option :value="CUSTOM">{{ $t("Custom (a font on this device)…") }}</option>
					</select>
					<input v-if="fontChoice('fontUi') === CUSTOM" class="input" :value="t.fontUi" :placeholder="$t('Font name, e.g. Verdana')" @change="setCustomFont('fontUi', $event.target.value)" />
				</div>
				<div class="field"><label>{{ $t("Monospace font") }}</label>
					<select class="select" :value="fontChoice('fontMono')" @change="chooseFont('fontMono', $event.target.value)">
						<option v-for="f in FONT_MONO" :key="f.label" :value="f.value">{{ f.label }}</option>
						<option :value="CUSTOM">{{ $t("Custom (a font on this device)…") }}</option>
					</select>
					<input v-if="fontChoice('fontMono') === CUSTOM" class="input" :value="t.fontMono" :placeholder="$t('Font name, e.g. Verdana')" @change="setCustomFont('fontMono', $event.target.value)" />
				</div>

				<h3 class="settings-h">{{ $t("Nick colours") }}</h3>
				<div class="field"><label>{{ $t("Saturation") }} — {{ t.nickSaturation }}%</label><input v-model.number="t.nickSaturation" type="range" min="0" max="100" /></div>
				<div class="field"><label>{{ $t("Lightness") }} — {{ t.nickLightness }}%</label><input v-model.number="t.nickLightness" type="range" min="20" max="90" /></div>
				<div style="display: flex; flex-wrap: wrap; gap: 0.2em 0.8em; padding: 0.6em; border-radius: var(--radius-sm); margin-bottom: 1em" :style="{ background: t.colors.bg }">
					<b v-for="n in SAMPLE_NICKS" :key="n" :style="{ color: nickColor(n) }">{{ n }}</b>
				</div>

				<h3 class="settings-h">{{ $t("Wallpaper") }}</h3>
				<div class="field">
					<input v-model="t.wallpaper" class="input" :placeholder="$t('https://…/image.jpg  or  linear-gradient(…)')" />
					<span class="hint">{{ $t("Tip: give surface colours some transparency (opacity sliders) so the wallpaper shows through.") }}</span>
				</div>
				<div class="field"><label>{{ $t("Dim") }} — {{ t.wallpaperDim }}%</label><input v-model.number="t.wallpaperDim" type="range" min="0" max="90" /></div>
				<div class="field"><label>{{ $t("Glass blur") }} — {{ t.blur }}px</label><input v-model.number="t.blur" type="range" min="0" max="24" /></div>

				<h3 class="settings-h">{{ $t("Custom CSS") }}</h3>
				<div class="field">
					<textarea v-model="t.customCSS" class="textarea" rows="6" :placeholder="$t('.msg-nick { letter-spacing: .02em }')"></textarea>
					<span class="hint">{{ state.server.allowCustomCSS === false ? $t("Disabled by the server administrator.") : $t("Applied live. Remote url()s and @import are stripped so shared themes can't track you.") }}</span>
				</div>

				<h3 class="settings-h">{{ $t("Accessibility") }}</h3>
				<div v-if="!warnings.length" class="hint" style="color: var(--success)">{{ $t("✓ All key text/background pairs meet WCAG contrast guidelines.") }}</div>
				<div v-for="w in warnings" :key="w.label" class="hint" style="color: var(--warning)">⚠ {{ $t(w.label) }}: {{ $t("{ratio}:1 (aim for {min}:1)", { ratio: w.ratio.toFixed(2), min: w.min }) }}</div>
			</div>
		</div>
	</div>
</template>
