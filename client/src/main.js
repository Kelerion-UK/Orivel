import "./lib/storage-migrate.js"; // first: before anything reads browser storage
import { createApp } from "vue";
import App from "./App.vue";
import "./styles/fonts.css";
import "./styles/app.css";
import { state, checkAuth, applyCurrentTheme, setActive, markActiveRead, send, checkSocket } from "./store.js";
import { bindNotifyState, installAudioUnlock } from "./lib/notify.js";
import { t, tn, setLanguage, i18n } from "./lib/i18n.js";
import { installTooltips } from "./lib/tooltip.js";
import { watch } from "vue";

bindNotifyState(state);
installAudioUnlock(); // so the first message sound isn't blocked by the browser
applyCurrentTheme();

// The server skips Web Push only while an Orivel window is on screen *and* in use (focused), so a desktop
// tab left open in the background doesn't stop the phone getting notifications.
const reportVisibility = () => send({ t: "visibility", hidden: document.hidden, focused: document.hasFocus() });
window.addEventListener("focus", () => {
	state.focused = true;
	markActiveRead(); // back to Orivel: the open conversation is read
	reportVisibility();
});
document.addEventListener("visibilitychange", () => {
	if (!document.hidden) {
		markActiveRead();
		checkSocket(); // a phone page coming back from the background often has a dead connection
	}
	reportVisibility();
});
window.addEventListener("online", () => checkSocket());
window.addEventListener("blur", () => {
	state.focused = false;
	reportVisibility();
});
// While in use, say so now and then: the server stops counting a window as in use after 90s of silence.
setInterval(() => {
	if (!document.hidden && document.hasFocus()) reportVisibility();
}, 45_000);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
	navigator.serviceWorker.register("/sw.js").catch(() => {});
	navigator.serviceWorker.addEventListener("message", (e) => {
		if (e.data?.type === "open-buffer" && e.data.bufId) setActive(e.data.bufId);
	});
}

// Phones: swipe right to open the conversation list, swipe left to close it. (Not only from the
// very edge: Android's own back gesture lives there.)
{
	let start = null;
	addEventListener(
		"touchstart",
		(e) => {
			const t = e.touches[0];
			const busy = e.target.closest?.("textarea, input, .popover, .modal, .media-wrap, pre, .embed-box");
			start = e.touches.length === 1 && innerWidth <= 760 && !busy ? { x: t.clientX, y: t.clientY, open: state.ui.sidebarOpen } : null;
		},
		{ passive: true },
	);
	addEventListener(
		"touchend",
		(e) => {
			if (!start) return;
			const t = e.changedTouches[0];
			const dx = t.clientX - start.x;
			const dy = Math.abs(t.clientY - start.y);
			if (dy < 50 && !start.open && dx > 80) state.ui.sidebarOpen = true;
			else if (dy < 50 && start.open && dx < -70) state.ui.sidebarOpen = false;
			start = null;
		},
		{ passive: true },
	);
}

// Interface language (Settings → Appearance → Language): loaded before the first paint, then followed
const app = createApp(App);
app.config.globalProperties.$t = t;
app.config.globalProperties.$tn = tn;
app.config.globalProperties.$i18nLang = () => i18n.lang; // for dates: toLocaleDateString($i18nLang())
setLanguage(state.prefs.language).finally(() => app.mount("#app"));
installTooltips();
watch(() => state.prefs.language, (l) => setLanguage(l));
checkAuth();
