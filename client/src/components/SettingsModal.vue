<script setup>
import { t as tr, LANGUAGES, resolveLanguage } from "../lib/i18n.js";
import HighlightRules from "./HighlightRules.vue";
import HideRules from "./HideRules.vue";
import { folderSaveSupported, getSaveFolder, chooseSaveFolder, clearSaveFolder } from "../lib/download.js";
import { computed, nextTick, onUnmounted, reactive, ref, watch } from "vue";
import { searchSettings } from "../lib/settingsIndex.js";
import IgnoreList from "./IgnoreList.vue";
import { saveThemeToAccount, deleteThemeFromAccount, resetReactionCheck, setCallAllowed, CLIENT_VERSION, state, closeModal, savePrefs, send, allThemes, findTheme, currentThemeId, uploadFile, uploadAvatarFile, toast, logout, activeNetwork, clampScale, openModal, isTouchDevice } from "../store.js";
import { requestNotificationPermission, playPing, showTestPopup } from "../lib/notify.js";
import { pushSupport, currentSubscription, enablePush, disablePush, testPush, forgetDevice, setPushSound } from "../lib/push.js";
import { normalizeTheme } from "../lib/themes.js";
import Icon from "./Icon.vue";
import SignedInDevices from "./SignedInDevices.vue";
import MyUploads from "./MyUploads.vue";
import DownloadData from "./DownloadData.vue";
import AccountSecurity from "./AccountSecurity.vue";
import Avatar from "./Avatar.vue";
import ThemeEditor from "./ThemeEditor.vue";
import { ACTIONS, ROLES, PROFILES, IRCD_FAMILIES, defaultsForProfile, operTemplate, detectIrcd } from "../lib/actions.js";
import { isEnabled } from "../lib/menuContext.js";

const tab = ref(state.ui.modalArg?.tab === "behaviour" ? "chat" : state.ui.modalArg?.tab || "appearance");
const editing = ref(null);
const p = state.prefs;
const TABS = [
	{ id: "appearance", label: "Appearance", icon: "eye" },
	{ id: "themes", label: "Themes", icon: "palette" },
	{ id: "chat", label: "Chat & media", short: "Chat", icon: "speech" },
	{ id: "notifications", label: "Notifications", short: "Alerts", icon: "bell" },
	{ id: "privacy", label: "Privacy", icon: "eye-off" },
	{ id: "account", label: "Account & security", short: "Account", icon: "settings" },
	{ id: "profile", label: "Profile & avatar", short: "Profile", icon: "user" },
	{ id: "menus", label: "Right-click menus", short: "Menus", icon: "list" },
	{ id: "about", label: "Help & about", short: "Help", icon: "info" },
];

// Guest (public) chat: no account to secure, and only the personal sections
const GUEST_TABS = ["appearance", "themes", "chat", "privacy", "profile", "about"];
const shownTabs = computed(() => (state.guest ? TABS.filter((t) => GUEST_TABS.includes(t.id)) : TABS));

const WHERE = [
	[/* i18n */ "A conversation's options", /* i18n */ "The ⋯ button at the top of it, or right-click it (on a phone, press and hold its title)"],
	[/* i18n */ "A person's options", /* i18n */ "Right-click or press and hold their name or picture"],
	[/* i18n */ "One message", /* i18n */ "Its ⋯ button: copy, quote, save, edit, delete"],
	[/* i18n */ "A network's settings", /* i18n */ "The cog beside its name in the sidebar"],
	[/* i18n */ "Saved messages, mentions, links", /* i18n */ "The magnifying glass: Search"],
];

// ---------- search ----------
const query = ref("");
const results = computed(() =>
	searchSettings(query.value, tr, (e) => {
		if (state.guest && (e.account || e.network || (e.tab && !GUEST_TABS.includes(e.tab)))) return false;
		if (e.touch && !isTouchDevice()) return false;
		return !(e.calls && !state.server.calls);
	}),
);
const tabName = (id) => tr(TABS.find((t) => t.id === id)?.label || id);
function flash(root, label) {
	const want = tr(label);
	const el = [...root.querySelectorAll("h3, b, label")].find((x) => x.textContent.trim().startsWith(want));
	if (!el) return;
	el.scrollIntoView({ block: "center" });
	const row = el.closest(".setting-row, .field, .sec-row, .row") || el;
	row.classList.add("flash");
	setTimeout(() => row.classList.remove("flash"), 1800);
}
async function go(e) {
	if (e.menu) return;
	query.value = "";
	if (e.network) {
		const netId = activeNetwork.value?.id || Object.keys(state.networks)[0];
		openModal("network", { netId });
		return setTimeout(() => flash(document, e.label), 150);
	}
	tab.value = e.tab;
	editing.value = null;
	await nextTick();
	setTimeout(() => body.value && flash(body.value, e.label), 60); // some sections load themselves first
}
const body = ref(null);

// ---------- right-click menus ----------
// IRC-operator choices only while you're opered on a connected network (a profile you already
// picked stays visible so you can see and change it). Channel-operator ones always show: you
// may have de-opped yourself and want the menu to op yourself back.
const privileges = computed(() => ({ ircop: Object.values(state.networks).some((n) => n.oper) }));
const profiles = computed(() => PROFILES.filter((pr) => pr.id !== "ircop" || privileges.value.ircop || p.menuProfile === "ircop"));
const builtinByRole = computed(() =>
	ROLES.filter((r) => r.id !== "custom" && (r.id !== "ircop" || privileges.value.ircop)).map((r) => ({ ...r, items: ACTIONS.filter((a) => a.role === r.id) })),
);
const menuFamily = computed(() => (p.ircdFamily && p.ircdFamily !== "auto" ? p.ircdFamily : detectIrcd(activeNetwork.value?.ircd)));
function templateText(a) {
	if (a.builtin) return a.builtin.startsWith("copy:") ? tr("clipboard") : tr("built-in");
	if (a.oper) return operTemplate(a.oper, menuFamily.value) || tr("— not available on this IRCd —");
	if (typeof a.template === "function") return tr("/mode {channel} … (adapts to the server's quiet mode)");
	return a.template;
}
function toggleItem(a, on) {
	p.menuItems = { ...(p.menuItems || {}), [a.id]: on };
	savePrefs();
}
function setProfile(id) {
	p.menuProfile = id;
	if (id !== "auto" && id !== "custom") p.menuItems = defaultsForProfile(id);
	savePrefs();
}
function roleState(role) {
	const items = ACTIONS.filter((a) => a.role === role);
	const on = items.filter((a) => isEnabled(a)).length;
	return on === 0 ? "none" : on === items.length ? "all" : "some";
}
function toggleRole(role, on) {
	const next = { ...(p.menuItems || {}) };
	for (const a of ACTIONS) if (a.role === role) next[a.id] = on;
	p.menuItems = next;
	savePrefs();
}
const CUSTOM_EXAMPLES = [
	{ label: "ChanServ AKICK…", role: "chanop", template: "/msg ChanServ AKICK {channel} ADD {banmask} {reason}" },
	{ label: "ChanServ access list", role: "chanop", template: "/msg ChanServ ACCESS {channel} LIST" },
	{ label: "NickServ INFO", role: "regular", template: "/msg NickServ INFO {nick}" },
	{ label: "OperServ AKILL…", role: "ircop", template: "/msg OperServ AKILL ADD +{duration} *@{host} {reason}" },
	{ label: "Check clones (Unreal)", role: "ircop", template: "/raw WHO *@{host} h" },
	{ label: "Warn in channel", role: "chanop", template: "/notice {channel} {nick}: please keep it civil 🙂" },
];
function addCustom(example) {
	const a = { id: "c" + Date.now().toString(36), label: "My action", role: "custom", template: "/msg {nick} hello!", enabled: true, ...(example || {}) };
	p.customActions = [...(p.customActions || []), a];
	savePrefs();
}
function updateCustom() {
	p.customActions = [...p.customActions];
	savePrefs();
}
function removeCustom(id) {
	p.customActions = p.customActions.filter((a) => a.id !== id);
	savePrefs();
}

// ---------- server-side settings ----------
const srv = reactive({
	highlightNick: state.settings.highlightNick !== false,
	highlightRules: JSON.parse(JSON.stringify(state.settings.highlightRules || [])),
	highlightExceptions: [...(state.settings.highlightExceptions || [])],
	hideRules: JSON.parse(JSON.stringify(state.settings.hideRules || [])),
	autoAway: state.settings.autoAway,
	awayMessage: state.settings.awayMessage,
	quitMessage: state.settings.quitMessage,
	partMessage: state.settings.partMessage,
	sendTyping: state.settings.sendTyping,
	noticesToServer: state.settings.noticesToServer,
	dmRequests: state.settings.dmRequests === true,
	whoisOpensQuery: state.settings.whoisOpensQuery !== false,
	pushPreview: state.settings.pushPreview !== false,
	// the time zone is this device's: the server needs it to hold pushes back at the right hours
	quietHours: { on: false, from: "22:00", to: "07:00", ...state.settings.quietHours, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "" },
});
const canHandleIrcLinks = !!navigator.registerProtocolHandler && window.isSecureContext;
function handleIrcLinks() {
	try {
		for (const p of ["irc", "ircs"]) navigator.registerProtocolHandler(p, location.origin + "/?irc=%s");
		toast(t("Your browser will ask you to confirm"));
	} catch {
		toast(t("This browser wouldn't allow it"), "error");
	}
}
// Server-side settings save themselves as you change them (no Save button to forget)
const saveState = ref(""); // "" | "pending" | "saved"
let saveTimer = null;
function saveServer() {
	clearTimeout(saveTimer);
	saveTimer = null;
	send({
		t: "settings",
		settings: { ...srv, highlightRules: srv.highlightRules.filter((r) => r.pattern.trim()), hideRules: srv.hideRules.filter((r) => r.pattern.trim()) },
	});
	saveState.value = "saved";
}
watch(
	srv,
	() => {
		saveState.value = "pending";
		clearTimeout(saveTimer);
		saveTimer = setTimeout(saveServer, 700);
	},
	{ deep: true },
);
onUnmounted(() => {
	if (saveTimer) saveServer(); // closing Settings straight after a change still keeps it
});

// ---------- profile (IRCv3 metadata) ----------
const nets = computed(() => Object.values(state.networks));
const profileNet = ref(activeNetwork.value?.id || nets.value[0]?.id || null);
const pnet = computed(() => state.networks[profileNet.value]);
const myMeta = computed(() => pnet.value?.config?.metadata || {});
const profile = reactive({
	avatar: myMeta.value.avatar || "",
	"display-name": myMeta.value["display-name"] || "",
	pronouns: myMeta.value.pronouns || "",
	status: myMeta.value.status || "",
	color: myMeta.value.color || "",
	url: myMeta.value.url || "",
});
// Each network has its own identity by default; copying a profile everywhere is opt-in.
const everywhere = ref(false);
const PROFILE_KEYS = ["avatar", "display-name", "pronouns", "status", "color", "url"];
function editNetwork(id) {
	profileNet.value = id;
	avatarError.value = "";
	loadProfile();
}
function metaOf(n) {
	return n?.config?.metadata || {};
}
function avatarPreview(url) {
	if (!url) return null;
	return url.startsWith(location.origin) || url.startsWith("/") ? url : "/img?url=" + encodeURIComponent(url);
}
function clearProfile(n) {
	const keys = PROFILE_KEYS.filter((k) => metaOf(n)[k]);
	if (!keys.length) return;
	if (!confirm(tr("Remove the profile ({fields}) published on {network}?", { fields: keys.join(", "), network: n.name }))) return;
	for (const key of keys) send({ t: "metadata-set", netId: n.id, key, value: "" });
	if (n.id === profileNet.value) for (const k of keys) profile[k] = "";
	toast(tr("Profile cleared on {network}", { network: n.name }));
}
function loadProfile() {
	const m = myMeta.value;
	for (const k of Object.keys(profile)) profile[k] = m[k] || "";
}
const uploading = ref(false);
// Shown under the explanation rather than as a toast: it often says what to do (log in to your
// nick first), which needs more than the few seconds a toast stays up.
const avatarError = ref("");
async function uploadAvatar(e) {
	const f = e.target.files?.[0];
	e.target.value = ""; // choosing the same file again should try again
	if (!f) return;
	avatarError.value = "";
	if (!f.type.startsWith("image/")) return void (avatarError.value = tr("Please choose an image."));
	uploading.value = true;
	try {
		const { url } = await uploadAvatarFile(await squareResize(f, 512), profileNet.value);
		profile.avatar = url;
	} catch (err) {
		avatarError.value = err.message;
	} finally {
		uploading.value = false;
	}
}
/** Centre-crop and downscale avatars client-side so uploads are small. */
async function squareResize(file, size) {
	if (file.type === "image/gif") return file; // keep animation
	const bmp = await createImageBitmap(file);
	const s = Math.min(bmp.width, bmp.height);
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = Math.min(size, s);
	canvas.getContext("2d").drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, canvas.width, canvas.height);
	const blob = await new Promise((r) => canvas.toBlob(r, "image/webp", 0.9));
	return new File([blob], "avatar.webp", { type: "image/webp" });
}
function saveProfile() {
	const targets = everywhere.value ? nets.value : nets.value.filter((n) => n.id === profileNet.value);
	if (everywhere.value && targets.length > 1 && !confirm(tr("Publish this same profile on all {n} networks ({networks})?", { n: targets.length, networks: targets.map((n) => n.name).join(", ") }))) return;
	let changed = 0;
	for (const n of targets) {
		for (const [key, value] of Object.entries(profile)) {
			if ((metaOf(n)[key] || "") === value) continue;
			send({ t: "metadata-set", netId: n.id, key, value });
			changed++;
		}
	}
	if (!changed) return toast(tr("Nothing changed"));
	everywhere.value = false;
	toast(
		targets.length > 1
			? tr("Profile published on {n} networks", { n: targets.length })
			: pnet.value?.metadataCap
				? tr("Profile published on {network}", { network: pnet.value.name })
				: tr("Saved for {network} — it will be published once the server supports IRCv3 metadata", { network: pnet.value?.name }),
	);
}
const previewUser = computed(() => ({ nick: pnet.value?.nick || state.user, avatar: profile.avatar ? (profile.avatar.startsWith(location.origin) ? profile.avatar : "/img?url=" + encodeURIComponent(profile.avatar)) : null, meta: { ...profile } }));

// ---------- themes ----------
const themes = computed(() => allThemes());
const activeTheme = computed(() => currentThemeId());
function pick(t) {
	if (p.themeMode === "auto") {
		if (t.dark) p.darkTheme = t.id;
		else p.lightTheme = t.id;
	} else p.theme = t.id;
	savePrefs();
}
function newTheme() {
	const base = findTheme(activeTheme.value);
	editing.value = { ...JSON.parse(JSON.stringify(base)), id: null, name: base.name + " (custom)", author: state.user, builtin: false };
}
function edit(t) {
	editing.value = JSON.parse(JSON.stringify(t));
}
async function onSaved(t) {
	if (!(await saveThemeToAccount(t))) return;
	pick(t);
	editing.value = null;
	toast(tr("“{theme}” saved to your account — it's on every device you sign in to", { theme: t.name }));
}
function onDelete(id) {
	deleteThemeFromAccount(id);
	if (p.theme === id) p.theme = "midnight";
	if (p.darkTheme === id) p.darkTheme = "midnight";
	if (p.lightTheme === id) p.lightTheme = "daylight";
	savePrefs();
	editing.value = null;
}
const themeGroups = computed(() => {
	const custom = (p.customThemes || []).map(normalizeTheme);
	return [
		{ id: "mine", label: "Your themes", hint: "Saved to your account — available on every device you sign in to", list: custom },
		{ id: "builtin", label: "Built-in themes", hint: "Click the pencil to make your own copy", list: themes.value.filter((t) => !custom.some((c) => c.id === t.id)) },
	];
});
function isCustom(t) {
	return (p.customThemes || []).some((x) => x.id === t.id);
}
const fileImport = ref(null);
async function importTheme(e) {
	const f = e.target.files?.[0];
	if (!f) return;
	try {
		const t = JSON.parse(await f.text());
		if (!t.colors || typeof t.colors !== "object") throw new Error(tr("Not an Orivel theme file"));
		const n = normalizeTheme({ ...t, id: "custom-" + Date.now().toString(36) });
		onSaved(n);
		toast(tr("Imported “{theme}”", { theme: n.name }));
	} catch (err) {
		toast(err.message, "error");
	}
	e.target.value = "";
}

function set(key, value) {
	p[key] = value;
	savePrefs();
}

// Push Notifications: one switch per device. It covers the browser's permission, notifications while
// Orivel is open (notifyDesktop) and Web Push for when it isn't (this device's subscription).
const notifPerm = ref("Notification" in window ? Notification.permission : "unsupported");
const refreshPerm = () => (notifPerm.value = "Notification" in window ? Notification.permission : "unsupported");
navigator.permissions?.query({ name: "notifications" }).then((st) => (st.onchange = refreshPerm)).catch(() => {});

// Settings → Appearance → Language: "Automatic" names what the browser asks for
const browserLanguageName = LANGUAGES.find((l) => l.code === resolveLanguage("auto"))?.name || "English";

// Settings → Appearance → Size
const SIZE_PRESETS = [
	{ v: 0.85, label: "Compact" },
	{ v: 1, label: "Normal" },
	{ v: 1.1, label: "Larger" },
];

// Settings → Appearance → Windows
const LAYOUT_CHOICES = [
	{ id: "single", label: "One at a time", text: "One conversation fills the window, as usual." },
	{ id: "tiled", label: "Tiled", text: "Side by side. Split a pane with the buttons in its title bar, or right-click a conversation → Open beside." },
	{ id: "floating", label: "Floating", text: "Each conversation in its own window: drag to move, corner to resize." },
];

// Web Push for this device
const push = reactive({ support: pushSupport(), busy: false, endpoint: null, mobile: /Android|iPhone|iPad/.test(navigator.userAgent) });
// On only while the server still has this device's subscription; it drops dead ones and tells every window.
watch(() => state.pushEndpoint, (e) => e && (push.endpoint = e));
const pushOn = computed(() => !!push.endpoint && (state.pushDevices || []).some((d) => d.endpoint === push.endpoint));
if (push.support.ok) currentSubscription().then((sub) => (push.endpoint = sub?.endpoint || null));
const otherDevices = computed(() => (state.pushDevices || []).filter((d) => d.endpoint !== push.endpoint));
const notificationsOn = computed(() => notifPerm.value === "granted" && p.notifyDesktop && (!push.support.ok || pushOn.value));
function popupTest() {
	showTestPopup();
}
async function notificationsToggle(on) {
	push.busy = true;
	try {
		if (on) {
			const r = await requestNotificationPermission();
			refreshPerm();
			if (r !== "granted") throw new Error(r === "unsupported" ? tr("This browser can't show notifications.") : tr("Notifications are blocked for this site in the browser's settings."));
			set("notifyDesktop", true);
			if (push.support.ok && !pushOn.value) {
				const sub = await enablePush();
				push.endpoint = sub.endpoint;
			}
			toast(pushOn.value ? tr("Push notifications are on for this device") : tr("Notifications are on while Orivel is open"));
		} else {
			set("notifyDesktop", false);
			if (pushOn.value) await disablePush();
			push.endpoint = null;
		}
	} catch (e) {
		toast(e.message, "error");
	} finally {
		push.busy = false;
	}
}
function setSound(on) {
	set("notifySound", on);
	if (pushOn.value) setPushSound(on).catch(() => {});
}
async function pushTest() {
	push.busy = true;
	toast(tr("Sent — checking it arrives…"));
	const r = await testPush().catch((e) => ({ ok: false, text: e.message }));
	push.busy = false;
	toast(r.text, r.ok ? undefined : "error");
}

const CAPS_SUPPORTED = [
	["draft/metadata-2 · metadata-3", /* i18n */ "Avatars, display names, pronouns, status & colour for users and channels"],
	["IRCCloud avatars", /* i18n */ "Public avatars for IRCCloud users derived from their uid/sid ident"],
	["chathistory", /* i18n */ "Server-side history, infinite scroll and DM discovery (TARGETS)"],
	["draft/read-marker", /* i18n */ "Read position synced across every client"],
	["+typing", /* i18n */ "Typing indicators, sent and received"],
	["+draft/react · +draft/unreact", /* i18n */ "Emoji reactions"],
	["+reply · +draft/reply", /* i18n */ "Threaded replies"],
	["draft/message-redaction", /* i18n */ "Deleting messages"],
	["draft/multiline", /* i18n */ "Multi-line messages and long pastes"],
	["draft/channel-rename", /* i18n */ "Channels can be renamed without losing history"],
	["echo-message · labeled-response", /* i18n */ "Reliable send confirmation"],
	["sasl (SCRAM-SHA-256, PLAIN, EXTERNAL)", /* i18n */ "Secure login incl. CertFP"],
	["sts", /* i18n */ "Automatic TLS upgrade policies"],
	["account-notify · account-tag · extended-join", /* i18n */ "Who's logged in, at a glance"],
	["away-notify · MONITOR · extended-monitor", /* i18n */ "Presence dots and online/offline for DMs"],
	["chghost · setname · invite-notify · multi-prefix · userhost-in-names", /* i18n */ "Accurate user state"],
	["batch · server-time · message-tags · cap-notify", /* i18n */ "The IRCv3 foundation"],
	["draft/account-registration", /* i18n */ "/register and /verify accounts from the client"],
	["bot mode · WHOX · STATUSMSG · UTF8ONLY · standard replies", /* i18n */ "Misc. niceties"],
];
const SHORTCUTS = [
	["Ctrl/⌘ K", /* i18n */ "Quick switcher"],
	["Ctrl/⌘ Shift F", /* i18n */ "Search messages"],
	["Alt ↑ / ↓", /* i18n */ "Previous / next conversation"],
	["Alt Shift ↑ / ↓", /* i18n */ "Previous / next unread"],
	["Alt 1–9", /* i18n */ "Jump to conversation"],
	["Tab", /* i18n */ "Complete nicks, #channels, /commands, :emoji:"],
	["Ctrl/⌘ B / I / U", /* i18n */ "Bold / italic / underline"],
	["↑ in empty input", /* i18n */ "Recall previous messages"],
	["Shift Enter", /* i18n */ "New line"],
	["Esc", /* i18n */ "Cancel reply / close"],
];
function clearHistory() {
	if (confirm(tr("Clear your typing history on all devices?"))) send({ t: "history-clear" });
}
// Save folder for image downloads (kept in this browser)
const canPickFolder = folderSaveSupported();
const saveFolder = ref(null);
getSaveFolder().then((d) => (saveFolder.value = d?.name || null));
async function pickFolder() {
	try {
		const name = await chooseSaveFolder();
		if (name) saveFolder.value = name;
	} catch (e) {
		toast(e.message || tr("Couldn't use that folder"), "error");
	}
}
async function forgetFolder() {
	await clearSaveFolder();
	saveFolder.value = null;
}
</script>

<template>
	<div class="backdrop" @mousedown.self="closeModal">
		<div class="modal xwide">
			<div class="modal-head">
				<Icon name="settings" />
				<h2>{{ $t("Settings") }}</h2>
				<input v-model="query" type="search" class="input settings-search" :placeholder="$t('Search settings')" :aria-label="$t('Search settings')" @keydown.enter="results.length && go(results[0])" @keydown.esc.stop="query = ''" />
				<button class="icon-btn" @click="closeModal"><Icon name="x" /></button>
			</div>
			<div class="settings-layout" style="display: flex; flex: 1; min-height: 0">
				<nav class="tabs">
					<button v-for="t in shownTabs" :key="t.id" class="tab" :class="{ on: tab === t.id }" @click="tab = t.id; editing = null; query = ''; $event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })">
						<Icon :name="t.icon" :size="16" /><span class="tab-long">{{ $t(t.label) }}</span><span class="tab-short">{{ $t(t.short || t.label) }}</span>
					</button>
					<div class="grow"></div>
					<button class="tab tab-signout" @click="logout"><Icon name="logout" :size="16" /><span>{{ state.guest ? $t("Leave chat") : $t("Sign out") }}</span></button>
				</nav>
				<div ref="body" class="modal-body">
					<template v-if="query.trim()">
						<p v-if="!results.length" class="muted">{{ $t("Nothing found.") }}</p>
						<component :is="e.menu ? 'div' : 'button'" v-for="e in results" :key="e.label + (e.tab || e.menu || 'net')" type="button" class="search-hit" :class="{ plain: e.menu }" @click="go(e)">
							<b>{{ $t(e.label) }}</b>
							<span>{{ e.menu ? $t(e.menu) : e.network ? $t("Network settings") : tabName(e.tab) }}</span>
						</component>
					</template>
					<!-- APPEARANCE -->
					<template v-else-if="tab === 'appearance'">
						<h3 class="settings-h">{{ $t("Language") }}</h3>
						<select class="select" style="width: min(100%, 24em)" :value="p.language || 'auto'" :aria-label="$t('Interface language')" @change="set('language', $event.target.value)">
							<option value="auto">🌐 {{ $t("Automatic") }} ({{ browserLanguageName }})</option>
							<option v-for="l in LANGUAGES" :key="l.code" :value="l.code" :lang="l.code">{{ l.flag }} {{ l.name }}{{ l.english !== l.name ? " — " + l.english : "" }}</option>
						</select>
						<p class="hint" style="margin: 0.4em 0 1em">{{ $t("Menus, buttons and settings. Messages from IRC stay as they are.") }}</p>
						<template v-if="state.server?.layouts">
							<h3 class="settings-h">{{ $t("Windows") }}</h3>
							<div class="layout-cards">
								<button v-for="l in LAYOUT_CHOICES" :key="l.id" type="button" class="layout-card" :class="{ on: p.layoutMode === l.id }" @click="set('layoutMode', l.id)">
									<svg viewBox="0 0 64 44" width="64" height="44" aria-hidden="true">
										<rect x="1" y="1" width="62" height="42" rx="5" class="lc-frame" />
										<rect x="4" y="4" width="12" height="36" rx="2" class="lc-side" />
										<template v-if="l.id === 'single'"><rect x="19" y="4" width="41" height="36" rx="2" class="lc-pane" /></template>
										<template v-else-if="l.id === 'tiled'">
											<rect x="19" y="4" width="20" height="36" rx="2" class="lc-pane" />
											<rect x="41" y="4" width="19" height="17" rx="2" class="lc-pane" />
											<rect x="41" y="23" width="19" height="17" rx="2" class="lc-pane" />
										</template>
										<template v-else>
											<rect x="21" y="7" width="24" height="19" rx="2" class="lc-pane lc-back" />
											<rect x="32" y="17" width="26" height="20" rx="2" class="lc-pane" />
										</template>
									</svg>
									<b>{{ $t(l.label) }}</b>
									<span>{{ $t(l.text) }}</span>
								</button>
							</div>
							<p class="hint" style="margin: 0.5em 0 1em">{{ $t("Just this device. Phones always show one at a time.") }}</p>
						</template>
						<h3 class="settings-h">{{ $t("Size") }}</h3>
						<div class="size-row">
							<div class="seg">
								<button v-for="z in SIZE_PRESETS" :key="z.v" :class="{ on: Math.abs((p.uiScale || 1) - z.v) < 0.001 }" @click="set('uiScale', z.v)">{{ $t(z.label) }}</button>
							</div>
							<input type="range" min="0.75" max="1.2" step="0.05" :value="p.uiScale || 1" :aria-label="$t('Interface size')" @input="set('uiScale', clampScale($event.target.value))" />
							<span class="size-pct">{{ Math.round((p.uiScale || 1) * 100) }}%</span>
						</div>
						<p class="hint" style="margin: 0.4em 0 1em">{{ $t("Text, spacing and avatars together. Just this device: smaller for a laptop, a little larger for a big screen.") }}</p>
						<h3 class="settings-h">{{ $t("Unread") }}</h3>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Pulse conversations with new messages") }}</b><span>{{ $t("Off: no pulsing in the sidebar; a thin coloured edge still marks where they are.") }}</span></div><input type="checkbox" class="switch" :checked="p.pulseUnread !== false" @change="set('pulseUnread', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Subtle unread counts") }}</b><span>{{ $t("Plain grey numbers instead of coloured badges. Mentions keep a hint of colour.") }}</span></div><input type="checkbox" class="switch" :checked="!!p.subtleCounts" @change="set('subtleCounts', $event.target.checked)" /></div>
						<h3 class="settings-h">{{ $t("Message layout") }}</h3>
						<div class="seg" style="margin-bottom: 0.6em">
							<button v-for="l in [['modern', /* i18n */ 'Modern'], ['bubbles', /* i18n */ 'Bubbles'], ['classic', /* i18n */ 'Classic IRC']]" :key="l[0]" :class="{ on: p.layout === l[0] }" @click="set('layout', l[0])">{{ $t(l[1]) }}</button>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Show avatars") }}</b><span>{{ $t("IRCv3 metadata avatars and IRCCloud public avatars, with generated fallbacks") }}</span></div><input type="checkbox" class="switch" :checked="p.showAvatars" @change="set('showAvatars', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Avatar shape") }}</b></div>
							<div class="seg"><button v-for="s in [['circle', /* i18n */ 'Circle'], ['squircle', /* i18n */ 'Rounded square'], ['square', /* i18n */ 'Square']]" :key="s[0]" :class="{ on: p.avatarShape === s[0] }" @click="set('avatarShape', s[0])">{{ $t(s[1]) }}</button></div>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Show display names") }}</b><span>{{ $t("Prefer the user's display-name metadata over their nick") }}</span></div><input type="checkbox" class="switch" :checked="p.showDisplayNames" @change="set('showDisplayNames', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Colours in messages") }}</b><span>{{ $t("Colours people and bots send. “Readable” lightens or darkens any that would be hard to read on your theme.") }}</span></div>
							<div class="seg"><button v-for="o in [['readable', 'Readable'], ['exact', 'As sent'], ['off', 'Off']]" :key="o[0]" :class="{ on: (p.messageColors || 'readable') === o[0] }" @click="set('messageColors', o[0])">{{ o[1] }}</button></div>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Coloured nicks") }}</b></div><input type="checkbox" class="switch" :checked="p.nickColors" @change="set('nickColors', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Clock") }}</b></div>
							<div class="seg"><button :class="{ on: p.timeFormat === '24' }" @click="set('timeFormat', '24')">24h</button><button :class="{ on: p.timeFormat === '12' }" @click="set('timeFormat', '12')">12h</button></div>
							<label class="row" style="font-size: 0.88em"><input type="checkbox" class="switch" :checked="p.showSeconds" @change="set('showSeconds', $event.target.checked)" /> {{ $t("seconds") }}</label>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Timestamps on every line") }}</b><span>{{ $t("Off: only on the first message of a group, and on hover") }}</span></div><input type="checkbox" class="switch" :checked="p.timestampsEveryLine !== false" @change="set('timestampsEveryLine', $event.target.checked)" /></div>
					</template>

					<!-- THEMES -->
					<template v-else-if="tab === 'themes'">
						<ThemeEditor v-if="editing" :theme="editing" :is-new="!editing.id || !isCustom(editing)" @save="onSaved" @delete="onDelete" @cancel="editing = null" />
						<template v-else>
							<div class="row" style="margin-bottom: 1em; flex-wrap: wrap">
								<div class="seg">
									<button :class="{ on: p.themeMode === 'fixed' }" @click="set('themeMode', 'fixed')">{{ $t("One theme") }}</button>
									<button :class="{ on: p.themeMode === 'auto' }" @click="set('themeMode', 'auto')">{{ $t("Follow system light/dark") }}</button>
								</div>
								<div class="grow"></div>
								<button class="btn sm" @click="fileImport.click()"><Icon name="upload" :size="15" /> {{ $t("Import") }}</button>
								<input ref="fileImport" type="file" accept=".json,application/json" hidden @change="importTheme" />
								<button class="btn sm primary" @click="newTheme"><Icon name="sparkles" :size="15" /> {{ $t("Create theme") }}</button>
							</div>
							<p v-if="p.themeMode === 'auto'" class="hint" style="margin-top: -0.4em">
								{{ $t("Light:") }} <b>{{ findTheme(p.lightTheme).name }}</b> {{ $t("· Dark:") }} <b>{{ findTheme(p.darkTheme).name }}</b> {{ $t("— click a theme to use it for its mode.") }}
							</p>
							<template v-for="grp in themeGroups" :key="grp.id">
							<h3 class="settings-h" style="margin-top: 1.2em">{{ $t(grp.label) }} <span class="faint" style="text-transform: none; letter-spacing: 0; font-weight: 500">— {{ $t(grp.hint) }}</span></h3>
							<div v-if="!grp.list.length" class="hint" style="margin-bottom: 0.6em">{{ $t("You haven't made any yet — click") }} <b>{{ $t("Create theme") }}</b>{{ $t(", or the pencil on any theme below.") }}</div>
							<div class="theme-grid">
								<div v-for="t in grp.list" :key="t.id" class="theme-card" :class="{ on: activeTheme === t.id || (p.themeMode === 'auto' && (p.lightTheme === t.id || p.darkTheme === t.id)) }" @click="pick(t)">
									<div class="tc-preview" :style="{ background: t.wallpaper && t.wallpaper.includes('gradient') ? t.wallpaper : t.colors.bg }">
										<div :style="{ background: t.colors.bgSidebar, padding: '8px 6px', display: 'flex', flexDirection: 'column', gap: '5px' }">
											<i :style="{ height: '6px', borderRadius: '3px', background: t.colors.bgActive }"></i>
											<i :style="{ height: '6px', width: '70%', borderRadius: '3px', background: t.colors.textFaint, opacity: 0.6 }"></i>
											<i :style="{ height: '6px', width: '80%', borderRadius: '3px', background: t.colors.textFaint, opacity: 0.6 }"></i>
										</div>
										<div style="padding: 9px; display: flex; flex-direction: column; gap: 6px">
											<div style="display: flex; gap: 5px; align-items: center"><i :style="{ width: '14px', height: '14px', borderRadius: '50%', background: t.colors.accent }"></i><i :style="{ height: '6px', width: '50%', borderRadius: '3px', background: t.colors.text }"></i></div>
											<i :style="{ height: '6px', width: '85%', borderRadius: '3px', background: t.colors.textMuted, opacity: 0.7 }"></i>
											<i :style="{ height: '14px', borderRadius: '4px', background: t.colors.mentionBg, borderLeft: `3px solid ${t.colors.mentionBorder}` }"></i>
											<i :style="{ height: '12px', marginTop: 'auto', borderRadius: '5px', background: t.colors.bgInput, border: `1px solid ${t.colors.border}` }"></i>
										</div>
									</div>
									<div class="tc-name">
										{{ t.name }}
										<small>{{ isCustom(t) ? "custom" : t.dark ? "dark" : "light" }}</small>
										<button class="icon-btn" style="width: 24px; height: 24px; margin-left: 0.2em" :title="isCustom(t) ? $t('Edit') : $t('Duplicate & edit')" @click.stop="isCustom(t) ? edit(t) : edit({ ...t, id: null, name: t.name + ' (custom)', author: state.user })"><Icon name="edit" :size="14" /></button>
									</div>
								</div>
							</div>
							</template>
							<p class="hint" style="margin-top: 1em">{{ $t("To give a theme to someone else, open it and use") }} <b>{{ $t("Share file") }}</b>{{ $t("; they add it with") }} <b>{{ $t("Import") }}</b>.</p>
						</template>
					</template>

					<!-- PROFILE -->
					<template v-else-if="tab === 'profile'">
						<p class="muted" style="margin-top: 0">
							{{ $t("Your profile is published to the IRC server as") }} <b>{{ $t("IRCv3 metadata") }}</b>{{ $t(", where the server supports it (marked ✓ below). Other people see it only if their app supports metadata too — many don't — and many servers only share it with people in a channel with you. Other Orivel users on this Orivel server see it everywhere, DMs included.") }}
						</p>
						<p v-if="avatarError" class="error-text" role="alert">{{ avatarError }}</p>
						<div class="row" style="flex-wrap: wrap; margin-bottom: 1em">
							<label class="label">{{ $t("Network") }}</label>
							<select v-model="profileNet" class="select" style="width: auto" @change="avatarError = ''; loadProfile()">
								<option v-for="n in nets" :key="n.id" :value="n.id">{{ n.name }}{{ n.metadataCap ? $t(" ✓ metadata") : n.status === "connected" ? $t(" — no metadata support") : "" }}</option>
							</select>
						</div>
						<!-- What each connection is publishing right now -->
						<div style="border: 1px solid var(--border); border-radius: var(--radius-sm); margin-bottom: 1.2em">
							<div v-for="n in nets" :key="n.id" class="row" style="padding: 0.5em 0.7em; border-bottom: 1px solid var(--border)" :style="n.id === profileNet ? 'background: var(--bg-active)' : ''">
								<Avatar :nick="n.nick" :user="{ nick: n.nick, avatar: avatarPreview(metaOf(n).avatar), meta: metaOf(n) }" :size="30" />
								<div class="grow" style="line-height: 1.25">
									<b>{{ metaOf(n)["display-name"] || n.nick }}</b>
									<span class="faint" style="font-size: 0.8em"> as {{ n.nick }} on {{ n.name }}</span>
									<div class="hint">
										{{ PROFILE_KEYS.filter((k) => metaOf(n)[k]).length ? $t("Publishing: ") + PROFILE_KEYS.filter((k) => metaOf(n)[k]).join(", ") : $t("No profile published") }}
										<template v-if="n.status === 'connected' && !n.metadataCap"> {{ $t("· server has no metadata support") }}</template>
									</div>
								</div>
								<button v-if="n.id !== profileNet" class="btn sm" @click="editNetwork(n.id)">{{ $t("Edit") }}</button>
								<span v-else class="chip accent">{{ $t("editing") }}</span>
								<button v-if="PROFILE_KEYS.some((k) => metaOf(n)[k])" class="btn sm ghost" :title="$t('Remove this network\'s profile')" @click="clearProfile(n)">{{ $t("Clear") }}</button>
							</div>
						</div>
						<div class="row" style="align-items: flex-start; gap: 1.4em; flex-wrap: wrap">
							<div style="text-align: center">
								<Avatar :nick="previewUser.nick || '?'" :user="previewUser" :size="112" />
								<div style="margin-top: 0.6em; display: flex; gap: 0.4em; justify-content: center">
									<label class="btn sm" :class="{ disabled: !state.server.avatarUploads }">
										<Icon name="image" :size="14" /> {{ uploading ? $t("Uploading…") : $t("Upload") }}
										<input type="file" accept="image/*" hidden :disabled="!state.server.avatarUploads" @change="uploadAvatar" />
									</label>
									<button v-if="profile.avatar" class="btn sm" @click="profile.avatar = ''">{{ $t("Remove") }}</button>
								</div>
							</div>
							<div class="grow" style="min-width: 260px">
								<div class="field"><label>{{ $t("Avatar URL") }}</label><input v-model="profile.avatar" class="input" :placeholder="$t('https://…/me.png')" /><span class="hint">{{ !state.server.avatarUploads ? $t("Uploads are disabled here: paste a link to an image instead.") : state.guest ? $t("Uploads need your registered nickname: log in to it first, and the avatar is kept for that account.") : $t("Uploads are hosted by this Orivel server. Make sure it's reachable publicly so others can see it.") }}</span></div>
								<div class="row">
									<div class="field grow"><label>{{ $t("Display name") }}</label><input v-model="profile['display-name']" class="input" maxlength="64" /></div>
									<div class="field" style="width: 140px"><label>{{ $t("Pronouns") }}</label><input v-model="profile.pronouns" class="input" maxlength="32" :placeholder="$t('they/them')" /></div>
								</div>
								<div class="field"><label>{{ $t("Status") }}</label><input v-model="profile.status" class="input" maxlength="120" :placeholder="$t('🎧 Listening to lo-fi')" /></div>
								<div class="row">
									<div class="field grow"><label>{{ $t("Website") }}</label><input v-model="profile.url" class="input" :placeholder="$t('https://')" /></div>
									<div class="field" style="width: 140px">
										<label>{{ $t("Name colour") }}</label>
										<div class="row" style="gap: 0.3em"><input type="color" :value="profile.color || '#8b7cff'" style="width: 40px; height: 36px; border: 0; background: none" @input="profile.color = $event.target.value" /><button v-if="profile.color" class="btn sm ghost" @click="profile.color = ''">{{ $t("reset") }}</button></div>
									</div>
								</div>
								<div class="row" style="flex-wrap: wrap">
									<button class="btn primary" @click="saveProfile">{{ everywhere ? $t("Publish on all networks") : $t("Publish on {network}", { network: pnet?.name || $t("this network") }) }}</button>
									<label class="row" style="font-size: 0.88em"><input v-model="everywhere" type="checkbox" class="switch" /> {{ $t("also copy to every other network") }}</label>
								</div>
							</div>
						</div>
					</template>

					<!-- RIGHT-CLICK MENUS -->
					<template v-else-if="tab === 'menus'">
						<p class="muted" style="margin-top: 0">{{ $t("Right-click (or long-press) any nick, avatar or member to get these actions. Choose which kinds of actions are useful to you.") }}</p>
						<h3 class="settings-h">{{ $t("Menu profile") }}</h3>
						<div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 0.5em">
							<button v-for="pr in profiles" :key="pr.id" class="theme-card" :class="{ on: p.menuProfile === pr.id }" style="text-align: left; padding: 0.6em 0.75em; color: var(--text)" @click="setProfile(pr.id)">
								<b>{{ $t(pr.label) }}</b>
								<div class="hint">{{ $t(pr.hint) }}</div>
							</button>
						</div>
						<p class="hint">{{ $t("Picking a profile also resets the ticks below to its defaults; you can then fine-tune them.") }}<template v-if="!privileges.ircop"> {{ $t("IRC-operator options appear here while you're opered.") }}</template></p>

						<h3 v-if="privileges.ircop" class="settings-h">{{ $t("IRC operator command syntax") }}</h3>
						<div v-if="privileges.ircop" class="row" style="flex-wrap: wrap">
							<select class="select" style="width: auto" :value="p.ircdFamily || 'auto'" @change="set('ircdFamily', $event.target.value)">
								<option v-for="f in IRCD_FAMILIES" :key="f.id" :value="f.id">{{ f.label }}</option>
							</select>
							<span class="hint">
								<template v-for="n in nets" :key="n.id">{{ n.name }}: <b>{{ n.ircd || "unknown" }}</b> → {{ detectIrcd(n.ircd) }}{{ n.oper ? $t(" (opered)") : "" }} · </template>
							</span>
						</div>

						<template v-for="r in builtinByRole" :key="r.id">
							<h3 class="settings-h row" style="justify-content: space-between">
								<span>{{ $t(r.label) }} <span class="faint" style="text-transform: none; letter-spacing: 0; font-weight: 500">— {{ $t(r.hint) }}</span></span>
								<label class="row" style="text-transform: none; letter-spacing: 0; font-weight: 500; font-size: 1.1em">
									<input type="checkbox" class="switch" :checked="roleState(r.id) !== 'none'" @change="toggleRole(r.id, $event.target.checked)" /> {{ $t("all") }}
								</label>
							</h3>
							<div v-for="a in r.items" :key="a.id" class="setting-row" style="padding: 0.4em 0">
								<div class="s-text">
									<b style="font-weight: 550">{{ $t(a.label).replace("{channel}", "#channel") }}</b>
									<span style="font-family: var(--font-mono)">{{ templateText(a) }}</span>
								</div>
								<input type="checkbox" class="switch" :checked="isEnabled(a)" @change="toggleItem(a, $event.target.checked)" />
							</div>
						</template>

						<h3 class="settings-h">{{ $t("Your own actions") }}</h3>
						<p class="hint" style="margin-top: 0">
							{{ $t("Placeholders:") }} <code>{nick} {user} {host} {account} {hostmask} {banmask} {accountban} {channel} {me}</code>{{ $t(". Anything else, like") }} <code>{reason}</code> {{ $t("or") }} <code>{duration}</code>{{ $t(", is asked for before sending. Put one command per line to send several.") }}
						</p>
						<div v-for="a in p.customActions" :key="a.id" class="ca-card" :class="{ off: a.enabled === false }">
							<div class="ca-head">
								<input type="checkbox" class="switch" :checked="a.enabled !== false" :title="a.enabled === false ? $t('Off — not shown in menus') : $t('On — shown in menus')" @change="a.enabled = $event.target.checked; updateCustom()" />
								<input v-model="a.label" class="input ca-name" :placeholder="$t('Name shown in the menu')" @change="updateCustom" />
								<button class="icon-btn" :title="$t('Delete this action')" @click="removeCustom(a.id)"><Icon name="trash" /></button>
							</div>
							<label class="ca-label">{{ $t("Command(s) to send") }} <span class="faint">{{ $t("— one per line") }}</span></label>
							<textarea v-model="a.template" class="textarea ca-cmd" rows="2" spellcheck="false" @change="updateCustom"></textarea>
							<div class="ca-opts">
								<label class="ca-field">
									<span class="ca-label">{{ $t("Show it in") }}</span>
									<select v-model="a.role" class="select" @change="updateCustom">
										<option value="regular">{{ $t("Everyone — always") }}</option>
										<option value="chanop">{{ $t("Channel operator — when you're op/halfop") }}</option>
										<option value="ircop">{{ $t("IRC operator — when you're opered") }}</option>
										<option value="custom">{{ $t("Your own actions — its own section") }}</option>
									</select>
								</label>
								<label class="ca-check"><input v-model="a.danger" type="checkbox" @change="updateCustom" /><span><b>{{ $t("Confirm before sending") }}</b><span class="faint">{{ $t("Shows the exact command first") }}</span></span></label>
								<label class="ca-check"><input v-model="a.noReply" type="checkbox" @change="updateCustom" /><span><b>{{ $t("The server doesn't reply to it") }}</b><span class="faint">{{ $t("Don't say “No reply from the server”") }}</span></span></label>
							</div>
						</div>
						<div class="row" style="flex-wrap: wrap; gap: 0.4em">
							<button class="btn sm primary" @click="addCustom()"><Icon name="plus" :size="14" /> {{ $t("New action") }}</button>
							<span class="hint">{{ $t("Examples:") }}</span>
							<button v-for="ex in CUSTOM_EXAMPLES" :key="ex.label" class="btn sm" @click="addCustom(ex)">{{ $t(ex.label) }}</button>
						</div>
					</template>

					<!-- NOTIFICATIONS -->
					<template v-else-if="tab === 'notifications'">
						<div class="setting-row">
							<div class="s-text">
								<b>{{ $t("Push Notifications") }}</b>
								<span v-if="notifPerm === 'denied'">{{ $t("Blocked for this site in the browser's settings. Allow notifications for this site there, then turn this on.") }}</span>
								<span v-else-if="notifPerm === 'unsupported'">{{ push.support.ok ? $t("This browser can't show notifications.") : $t(push.support.why) }}</span>
								<span v-else-if="!push.support.ok">{{ $t(push.support.why) }} {{ $t("Until then, notifications only show while Orivel is open.") }}</span>
								<span v-else>{{ push.mobile ? $t("Highlights and direct messages on this phone, even when Orivel is closed (end-to-end encrypted)") : $t("Highlights and direct messages on this computer, even when Orivel is closed (end-to-end encrypted)") }}</span>
							</div>
							<button v-if="pushOn" class="btn sm ghost" :disabled="push.busy" @click="pushTest">{{ $t("Test") }}</button>
							<input type="checkbox" class="switch" :checked="notificationsOn" :disabled="push.busy || notifPerm === 'unsupported'" @change="notificationsToggle($event.target.checked)" />
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Sound on this device") }}</b><span>{{ $t("Just this phone or computer, including its push notifications. Turn it off here and leave it on elsewhere.") }}</span></div><button class="btn sm ghost" @click="playPing">{{ $t("Test") }}</button><input type="checkbox" class="switch" :checked="p.notifySound" @change="setSound($event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Pop-up in the corner") }}</b><span>{{ $t("A small card at the bottom right for 3 seconds: who it's from and why (mention, direct message). Click it to open the conversation. Just this device.") }}</span></div><button class="btn sm ghost" @click="popupTest">{{ $t("Test") }}</button><input type="checkbox" class="switch" :checked="p.notifyPopup" @change="set('notifyPopup', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Notify for every direct message") }}</b></div><input type="checkbox" class="switch" :checked="p.notifyDMs" @change="set('notifyDMs', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Quiet hours") }}</b><span>{{ $t("No sounds, pop-ups or push notifications between these times. Messages still arrive.") }}</span></div>
							<template v-if="srv.quietHours.on">
								<input v-model="srv.quietHours.from" type="time" class="input" style="width: auto" :aria-label="$t('From')" />
								<input v-model="srv.quietHours.to" type="time" class="input" style="width: auto" :aria-label="$t('To')" />
							</template>
							<input v-model="srv.quietHours.on" type="checkbox" class="switch" />
						</div>
						<div v-if="state.pushDevices?.length" class="setting-row">
							<div class="s-text"><b>{{ $t("Show message text in push notifications") }}</b><span>{{ $t("Off: just “New message”. Lock screens can show notification text.") }}</span></div>
							<input v-model="srv.pushPreview" type="checkbox" class="switch" />
						</div>
						<div v-if="otherDevices.length" class="push-devices">
							<div class="hint">{{ $t("Other devices getting notifications:") }}</div>
							<div v-for="d in otherDevices" :key="d.endpoint" class="push-device">
								<span>{{ d.device || $t("Device") }} · {{ $t("added {date}", { date: new Date(d.added).toLocaleDateString($i18nLang()) }) }}</span>
								<button class="btn sm ghost" @click="forgetDevice(d.endpoint)">{{ $t("Remove") }}</button>
							</div>
						</div>
						<HighlightRules :cfg="srv" />
						<p class="save-state" :class="saveState">{{ saveState === "pending" ? $t("Saving…") : saveState === "saved" ? $t("Saved ✓ — kept on the server for all your devices") : $t("Changes are saved automatically") }}</p>
					</template>

					<!-- CHAT & MEDIA -->
					<template v-else-if="tab === 'chat'">
						<h3 class="settings-h">{{ $t("Messages and media") }}</h3>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Show joins, parts & quits") }}</b></div><input type="checkbox" class="switch" :checked="p.showEvents" @change="set('showEvents', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Condense events") }}</b><span>{{ $t("“alice, bob and 3 others joined”") }}</span></div><input type="checkbox" class="switch" :checked="p.condenseEvents" @change="set('condenseEvents', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Link previews") }}</b><span>{{ $t("Fetched by your Orivel server, so your IP isn't exposed to sites") }}</span></div><input type="checkbox" class="switch" :checked="p.linkPreviews" @change="set('linkPreviews', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Show images & videos automatically") }}</b><span>{{ $t("Otherwise they wait for a click") }}</span></div><input type="checkbox" class="switch" :checked="p.autoExpandMedia" @change="set('autoExpandMedia', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text">
								<b>{{ $t("Largest file to show automatically") }}</b>
								<span>{{ $t("Bigger images and videos show a “Show (23 MB)” button instead. This server's own limit is {n} MB.", { n: state.server.mediaMaxMB || 50 }) }}</span>
							</div>
							<select class="select" style="width: auto" :value="p.mediaMaxMB ?? 10" @change="set('mediaMaxMB', Number($event.target.value))">
								<option v-for="mb in [1, 2, 5, 10, 25, 50, 100].filter((x) => x <= (state.server.mediaMaxMB || 50))" :key="mb" :value="mb">{{ mb }} MB</option>
								<option :value="0">{{ $t("Up to the server's limit") }}</option>
							</select>
						</div>
						<div class="setting-row">
							<div class="s-text">
								<b>{{ $t("Save folder for downloads") }}</b>
								<span v-if="!canPickFolder">{{ $t("Downloads go to your browser's downloads folder. Picking a folder here needs Chrome, Edge, Brave or Opera, and Orivel on HTTPS.") }}</span>
								<span v-else-if="saveFolder">{{ $t("Images are saved straight into") }} <b>{{ saveFolder }}</b> {{ $t("(this browser only)") }}</span>
								<span v-else>{{ $t("Not set: your browser's downloads folder is used") }}</span>
							</div>
							<div v-if="canPickFolder" class="row" style="gap: 0.4em">
								<button class="btn sm" @click="pickFolder">{{ saveFolder ? $t("Change…") : $t("Choose folder…") }}</button>
								<button v-if="saveFolder" class="btn sm ghost" @click="forgetFolder">{{ $t("Use downloads") }}</button>
							</div>
						</div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Preview size") }}</b><span>{{ $t("Image thumbnail size (click any image to see it full size), and the size of videos and link cards") }}</span></div>
							<div class="seg"><button v-for="sz in ['small', 'medium', 'large']" :key="sz" :class="{ on: (p.mediaSize || 'medium') === sz }" @click="set('mediaSize', sz)">{{ sz }}</button></div>
						</div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Emoji reactions when hovering a message") }}</b><span>{{ $t("Quick 👍 ❤️ 😂 and the add-reaction button. Reactions others add still show.") }}</span></div>
							<input type="checkbox" class="switch" :checked="p.hoverReactions !== false" @change="set('hoverReactions', $event.target.checked)" />
						</div>
						<div v-for="(on, id) in state.reactionsDropped" :key="id" class="setting-row">
							<div class="s-text"><b>{{ $t("Reactions are off on {network}", { network: state.networks[id]?.name || $t("a network") }) }}</b><span>{{ $t("Its server didn't pass reactions on. Turn them back on after fixing the server (e.g. loading third/react on UnrealIRCd).") }}</span></div>
							<button class="btn sm" @click="resetReactionCheck(id)">{{ $t("Try again") }}</button>
						</div>
						<div v-if="state.server.voiceNotes && state.server.uploads" class="setting-row">
							<div class="s-text"><b>{{ $t("Voice notes") }}</b><span>{{ state.server.speechToText ? $t("The microphone button next to the paperclip. Send the recording as an audio link, or turn what you say into text.") : $t("The microphone button next to the paperclip sends the recording as an audio link.") }}</span></div>
							<select v-if="state.server.speechToText" class="select" style="width: auto" :value="p.voiceMode || 'link'" @change="set('voiceMode', $event.target.value)">
								<option value="link">{{ $t("Send audio link") }}</option>
								<option value="text">{{ $t("Speech to text") }}</option>
							</select>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Show typing indicators") }}</b></div><input type="checkbox" class="switch" :checked="p.showTyping" @change="set('showTyping', $event.target.checked)" /></div>
						<h3 class="settings-h">{{ $t("Writing") }}</h3>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Typing history") }}</b><span>{{ $t("↑ / ↓ in an empty message box steps through what you've typed in that window ({n} lines in all, kept on the server like .bash_history, so it follows you between devices). Lines with passwords (/oper, NickServ IDENTIFY…) are never saved.", { n: state.inputHistory.length }) }}</span></div>
							<button class="btn sm" :disabled="!state.inputHistory.length" @click="clearHistory">{{ $t("Clear") }}</button>
						</div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Enter sends") }}</b><span>{{ $t("Shift+Enter always inserts a new line") }}</span></div><input type="checkbox" class="switch" :checked="p.enterSends" @change="set('enterSends', $event.target.checked)" /></div>
						<div class="setting-row">
							<div class="s-text"><b>{{ $t("Word suggestions") }}</b><span>{{ $t("Like predictive text on a phone: words this chat uses, a dictionary, and what usually comes next. Tab takes the first, or tap one. Set per device (on by default on phones and tablets); worked out in your browser, nothing is sent anywhere") }}</span></div>
							<div class="seg"><button v-for="m in ['strip', 'inline', 'off']" :key="m" :class="{ on: (p.predictive || 'off') === m }" @click="set('predictive', m)">{{ m === "strip" ? $t("3 above the box") : m === "inline" ? "inline" : "off" }}</button></div>
						</div>
						<div v-if="isTouchDevice()" class="setting-row"><div class="s-text"><b>{{ $t("@ button for nicks (phones)") }}</b><span>{{ $t("Beside the message box in channels: opens the list of nicks. Without it, typing @ opens the same list. Just this device.") }}</span></div><input type="checkbox" class="switch" :checked="p.nickButton !== false" @change="set('nickButton', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Phone keyboard capitals and autocorrect") }}</b><span>{{ $t("Off stops the phone capitalising the first letter of each message and changing words as you type (handy for nicks). Some Android keyboards ignore the autocorrect part") }}</span></div><input type="checkbox" class="switch" :checked="p.phoneCaps !== false" @change="set('phoneCaps', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Suggest fixes for typos") }}</b><span>{{ $t("Before sending a likely mistyped command, services command, nick or channel, ask \"Did you mean …?\" (Tab uses it, Enter sends as typed)") }}</span></div><input type="checkbox" class="switch" :checked="p.autocorrect !== false" @change="set('autocorrect', $event.target.checked)" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Replace :shortcodes: with emoji") }}</b></div><input type="checkbox" class="switch" :checked="p.emojiShortcodes" @change="set('emojiShortcodes', $event.target.checked)" /></div>
						<h3 class="settings-h">{{ $t("Commands and links") }}</h3>
						<div class="setting-row"><div class="s-text"><b>{{ $t("/whois opens a conversation") }}</b><span>{{ $t("Switches to a private window with them and shows the WHOIS details there") }}</span></div><input v-model="srv.whoisOpensQuery" type="checkbox" class="switch" /></div>
						<div v-if="!state.guest && canHandleIrcLinks" class="setting-row"><div class="s-text"><b>{{ $t("Open irc:// links here") }}</b><span>{{ $t("Ask this browser to send irc:// and ircs:// links to this app. You're always asked before anything joins or connects.") }}</span></div><button class="btn sm" @click="handleIrcLinks">{{ $t("Set up") }}</button></div>
						<div v-if="!state.guest" class="row">
							<div class="field grow"><label>{{ $t("Quit message") }}</label><input v-model="srv.quitMessage" class="input" :placeholder="state.server?.quitMessage || $t('Server default')" /></div>
							<div class="field grow"><label>{{ $t("Part message") }}</label><input v-model="srv.partMessage" class="input" :placeholder="state.server?.partMessage || $t('Server default')" /></div>
						</div>
						<p class="save-state" :class="saveState">{{ saveState === "pending" ? $t("Saving…") : saveState === "saved" ? $t("Saved ✓ — kept on the server for all your devices") : $t("Changes are saved automatically") }}</p>
					</template>

					<!-- PRIVACY -->
					<template v-else-if="tab === 'privacy'">
						<h3 class="settings-h">{{ $t("Direct messages") }}</h3>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Message requests") }}</b><span>{{ $t("A first message from someone new waits in its own list: no notification, no link or image previews, until you accept it.") }}</span></div><input v-model="srv.dmRequests" type="checkbox" class="switch" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Send notices from strangers to the server tab") }}</b></div><input v-model="srv.noticesToServer" type="checkbox" class="switch" /></div>
						<IgnoreList />
						<HideRules :cfg="srv" />
						<template v-if="state.server.calls && !state.guest">
						<h3 class="settings-h">{{ $t("Calls") }}</h3>
						<div v-if="state.server.calls && !state.guest" class="setting-row">
							<div class="s-text"><b>{{ $t("Voice calls") }}</b><span>{{ $t("Who can ring you. Calls only work between people using this Orivel server, and go through its relay so nobody sees your address.") }}</span></div>
							<select class="select" style="width: auto" :value="p.callsFrom || 'known'" @change="set('callsFrom', $event.target.value)">
								<option value="known">{{ $t("People I allow") }}</option>
								<option value="everyone">{{ $t("Everyone") }}</option>
								<option value="nobody">{{ $t("Nobody") }}</option>
							</select>
						</div>
						<div v-if="state.server.calls && !state.guest && (p.callsFrom || 'known') === 'known'" class="setting-row">
							<div class="s-text">
								<b>{{ $t("Allowed to call me") }}</b>
								<span v-if="!state.settings.callAllow?.length">{{ $t("Nobody yet. Right-click someone and choose “Allow to call me”.") }}</span>
								<div v-else class="chips">
									<span v-for="e in state.settings.callAllow" :key="e.net + e.nick" class="chip">{{ e.nick }}<small v-if="Object.keys(state.networks).length > 1"> · {{ state.networks[e.net]?.name || e.net }}</small><button :title="$t('Remove')" @click="setCallAllowed(e.net, e.nick, false)">×</button></span>
								</div>
							</div>
						</div>
						</template>
						<h3 class="settings-h">{{ $t("What others see") }}</h3>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Send typing notifications") }}</b></div><input v-model="srv.sendTyping" type="checkbox" class="switch" /></div>
						<div class="setting-row"><div class="s-text"><b>{{ $t("Mark me away when no browser is open") }}</b></div><input v-model="srv.autoAway" type="checkbox" class="switch" /></div>
						<div class="field" style="margin-top: 1em"><label>{{ $t("Away message") }}</label><input v-model="srv.awayMessage" class="input" /></div>
						<p class="save-state" :class="saveState">{{ saveState === "pending" ? $t("Saving…") : saveState === "saved" ? $t("Saved ✓ — kept on the server for all your devices") : $t("Changes are saved automatically") }}</p>
					</template>

					<!-- ACCOUNT -->
					<template v-else-if="tab === 'account'">
						<AccountSecurity />
						<SignedInDevices />
						<MyUploads />
						<DownloadData v-if="!state.guest" />
					</template>

					<!-- ABOUT -->
					<template v-else-if="tab === 'about'">
						<div class="row" style="margin-bottom: 1em">
							<img src="/icon.svg" width="48" height="48" alt="" />
							<div>
								<!-- The software's own name (the installation's name is for titles and menus) and the server's version -->
								<b style="font-size: 1.2em">Orivel</b> <span class="muted" style="font-size: 1.05em">{{ state.server.version }}</span>
								<span v-if="CLIENT_VERSION !== state.server.version" class="chip" style="margin-left: 0.5em; color: var(--warning)">{{ $t("this page is running {version} — reload", { version: CLIENT_VERSION }) }}</span>
								<div class="muted">{{ $t("A modern, self-hosted IRCv3 web client. Signed in as {user}.", { user: state.user }) }}</div>
								<div v-if="state.server.sourceUrl" class="muted"><a :href="state.server.sourceUrl" target="_blank" rel="noopener noreferrer">{{ $t("Source code") }}</a> · AGPL-3.0</div>
							</div>
						</div>
						<div v-if="state.server.newRelease" class="setting-row" style="padding: 0.5em 0.7em; border: 1px solid var(--accent); border-radius: var(--radius-sm); margin-bottom: 1em">
							<div class="s-text">
								<b>{{ $t("Orivel {version} is available", { version: state.server.newRelease.version }) }}</b>
								<span>{{ $t("This server runs {version}. To install it, run on the server:", { version: state.server.version }) }} <code>sudo orivel update --latest</code></span>
								<a v-if="state.server.newRelease.page" :href="state.server.newRelease.page" target="_blank" rel="noopener noreferrer">{{ $t("What's new") }}</a>
							</div>
						</div>
						<h3 class="settings-h">{{ $t("Where to find things") }}</h3>
						<div v-for="[what, where] in WHERE" :key="what" class="setting-row" style="padding: 0.4em 0"><div class="s-text"><b>{{ $t(what) }}</b><span>{{ $t(where) }}</span></div></div>
						<h3 class="settings-h">{{ $t("Keyboard shortcuts") }}</h3>
						<div v-for="[k, v] in SHORTCUTS" :key="k" class="setting-row" style="padding: 0.4em 0"><div class="s-text">{{ $t(v) }}</div><kbd>{{ k }}</kbd></div>
						<h3 class="settings-h">{{ $t("IRCv3 support") }}</h3>
						<div v-for="[k, v] in CAPS_SUPPORTED" :key="k" class="setting-row" style="padding: 0.45em 0">
							<div class="s-text"><b style="font-family: var(--font-mono); font-size: 0.85em">{{ k }}</b><span>{{ $t(v) }}</span></div>
						</div>
					</template>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
.settings-search { margin-left: auto; width: min(18em, 55%); }
@media (max-width: 600px) {
	.setting-row .select { max-width: 45vw; text-overflow: ellipsis; }
}
.search-hit { display: flex; flex-direction: column; align-items: flex-start; gap: 0.15em; width: 100%; text-align: start; background: none; border: 0; border-bottom: 1px solid var(--border); padding: 0.6em 0.3em; color: var(--text); font: inherit; cursor: pointer; }
.search-hit span { color: var(--text-muted); font-size: 0.86em; }
.search-hit:not(.plain):hover { background: var(--bg-active); }
.search-hit.plain { cursor: default; }
:deep(.flash) { animation: settings-flash 1.8s ease; }
@keyframes settings-flash { 0%, 60% { background: color-mix(in srgb, var(--accent) 28%, transparent); border-radius: 6px; } 100% { background: transparent; } }
</style>
