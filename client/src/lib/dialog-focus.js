// Windows with a box to type in: the cursor goes there when they open, and back to the message box when they close.
// (The autofocus attribute only works once per page, so what you typed went into the message box instead.)
import { nextTick, onMounted, onUnmounted } from "vue";
import { isTouchDevice } from "../store.js";

let back = null; // what had the cursor before; kept when one window opens from another

export function takeFocus(el, doc = document) {
	const now = doc.activeElement;
	if (!now?.closest?.(".modal")) back = now;
	el?.focus();
}
export function giveBack(doc = document) {
	if (doc.activeElement && doc.activeElement !== doc.body) return; // a conversation just opened, or another window
	// Opened with a button, that had the cursor: typing belongs in the message box (the current one, of several side by side)
	const typing = back?.isConnected && /^(TEXTAREA|INPUT)$/.test(back.tagName);
	(typing ? back : doc.querySelector(".tile-pane.current .composer textarea") || doc.querySelector(".composer textarea"))?.focus({ preventScroll: true });
}

/** `input`: a ref to the box. Returns a function that puts the cursor there again (once it is drawn). */
export function useDialogFocus(input) {
	if (isTouchDevice()) return () => {}; // the keyboard would cover the window
	onMounted(() => takeFocus(input.value));
	onUnmounted(() => setTimeout(() => giveBack())); // after the click or key that closed it has run its course
	return () => nextTick(() => input.value?.focus());
}
