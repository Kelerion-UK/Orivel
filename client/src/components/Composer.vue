<script setup>
import { isTypingMessage } from "../lib/typing.js";
import { t, tn } from "../lib/i18n.js";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { state, sendText, send, getUser, uploadFile, transcribeFile, toast, request, predictor, ensureDictionary, setDraft, isTouchDevice } from "../store.js";
import { dropButtonAt, matchNicks, openNickAt } from "../lib/nick-list.js";
import { applySuggestion } from "../lib/predict.js";
import { fold, stripFormatting, nickColor, nickStyle } from "../lib/format.js";
import { searchEmoji, replaceShortcodes } from "../lib/emoji.js";
import { suggestFix } from "../lib/autocorrect.js";
import { detectIrcd } from "../lib/actions.js";
import Icon from "./Icon.vue";
import Avatar from "./Avatar.vue";
import EmojiPicker from "./EmojiPicker.vue";
import FormatPicker from "./FormatPicker.vue";
import RichText from "./RichText.vue";
import { applyFormat, hasFormatting } from "../lib/compose-format.js";

const props = defineProps({ buffer: { type: Object, required: true } });
const ta = ref(null);
const fileInput = ref(null);
const text = ref(loadDraft());
const ac = ref(null); // { items, index, start, end }
// "Did you mean …?": { original, text, reason } while shown; sendAsTyped: the text Enter now sends as is
const fix = ref(null);
let sendAsTyped = null;
const showEmoji = ref(false);
// Like the other menus: a tap or click anywhere else, or Esc, closes the picker
const emojiWrap = ref(null);
function emojiOutside(e) {
	if (e.type === "keydown" ? e.key === "Escape" : !emojiWrap.value?.contains(e.target)) showEmoji.value = false;
}
watch(showEmoji, (open) => {
	const fn = open ? "addEventListener" : "removeEventListener";
	document[fn]("pointerdown", emojiOutside, true);
	document[fn]("keydown", emojiOutside, true);
});
// The colour panel closes the same way
const showFormat = ref(false);
const formatWrap = ref(null);
function formatOutside(e) {
	if (e.type === "keydown" ? e.key === "Escape" : !formatWrap.value?.contains(e.target)) showFormat.value = false;
}
watch(showFormat, (open) => {
	const fn = open ? "addEventListener" : "removeEventListener";
	document[fn]("pointerdown", formatOutside, true);
	document[fn]("keydown", formatOutside, true);
});
onBeforeUnmount(() => {
	document.removeEventListener("pointerdown", emojiOutside, true);
	document.removeEventListener("keydown", emojiOutside, true);
	document.removeEventListener("pointerdown", formatOutside, true);
	document.removeEventListener("keydown", formatOutside, true);
});
const uploading = ref(0);

// per-buffer drafts (synced between your devices) and input history
function loadDraft() {
	return state.drafts[props.buffer.id] || "";
}
function saveDraft() {
	// While editing a sent message the box holds that message, not a draft: saving it would bring
	// the old line back the next time this window opens.
	if (state.ui.editing?.bufId === props.buffer.id) return;
	setDraft(props.buffer.id, text.value);
}
// ↑/↓ history is shared by all windows and kept on the server (survives reloads, follows you between devices)
let historyPos = -1;
let recalled = null; // the line ↑ put in the box; editing it stops history browsing

const net = computed(() => state.networks[props.buffer.netId]);
const replyTo = computed(() => (state.ui.replyTo?.bufId === props.buffer.id ? state.ui.replyTo.msg : null));
// Editing one of your messages: the box holds its text until you send (Enter) or cancel (Esc).
const editing = computed(() => (state.ui.editing?.bufId === props.buffer.id ? state.ui.editing : null));
let draftBeforeEdit = null;
watch(editing, (e, old) => {
	if (e && e !== old) {
		if (draftBeforeEdit === null) draftBeforeEdit = text.value;
		text.value = e.text;
		nextTick(() => {
			autoSize();
			ta.value?.focus();
			ta.value?.setSelectionRange(text.value.length, text.value.length);
		});
	} else if (!e && old) {
		text.value = draftBeforeEdit ?? "";
		draftBeforeEdit = null;
		saveDraft(); // the draft is what was there before the edit, whatever was typed during it
		nextTick(autoSize);
	}
});
function cancelEdit() {
	state.ui.editing = null;
}
async function submitEdit() {
	const e = editing.value;
	const value = text.value.trim();
	if (!value) return toast(t("To remove a message, use Delete instead"), "error");
	const r = await request({ t: "edit", netId: e.netId, msgid: e.msgid, text: value });
	if (!r.ok) return toast(r.error || t("Couldn't edit that message"), "error");
	state.ui.editing = null;
	if (!r.unchanged) toast(r.applied ? tn(r.applied, "Edited — updated for {n} other Orivel user", "Edited — updated for {n} other Orivel users") : t("Edited — no other Orivel users on this network have it"));
}
const typers = computed(() => {
	if (!state.prefs.showTyping) return [];
	return Object.values(state.typing[props.buffer.id] || {}).filter((t) => t.state === "active").map((t) => t.nick);
});
const placeholder = computed(() => {
	const b = props.buffer;
	if (b.type === "server") return t("/join #channel, or a raw command");
	return t("Message {name}", { name: b.name });
});

// ---------- typing notifications ----------
let typingState = "done";
let pausedTimer;
function typing(stateName) {
	if (props.buffer.type === "server" || !net.value?.features?.typing) return;
	if (stateName === typingState && stateName !== "active") return;
	typingState = stateName;
	send({ t: "typing", netId: props.buffer.netId, bufId: props.buffer.id, state: stateName });
}
function onInput() {
	state.lastKeyAt = Date.now();
	autoSize();
	saveDraft();
	updateAutocomplete();
	updatePredictions();
	if (isTypingMessage(text.value)) {
		typing("active");
		clearTimeout(pausedTimer);
		pausedTimer = setTimeout(() => typing("paused"), 5000);
	} else {
		clearTimeout(pausedTimer); // emptied, or a command now: stop showing the dots
		typing("done");
	}
}

// The box grows with its text. It's measured on a hidden copy, and the real box is only touched when
// its height actually changes: setting it to "auto" and back on every key made the browser lay out
// the whole message list each time (150 ms+ per key with a long history, in Firefox).
let mirror = null;
const MIRRORED = ["boxSizing", "width", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "wordSpacing", "lineHeight", "textTransform", "textIndent", "tabSize", "whiteSpace", "overflowWrap", "wordBreak", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle", "minHeight", "maxHeight"];
function autoSize() {
	const el = ta.value;
	if (!el) return;
	if (!mirror) {
		mirror = document.createElement("textarea");
		mirror.setAttribute("aria-hidden", "true");
		mirror.tabIndex = -1;
		mirror.rows = 1;
		mirror.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;contain:layout style;overflow:hidden;height:auto;resize:none;pointer-events:none";
		document.body.appendChild(mirror);
	}
	const cs = getComputedStyle(el);
	for (const k of MIRRORED) mirror.style[k] = cs[k];
	mirror.value = el.value;
	const h = Math.min(mirror.scrollHeight, window.innerHeight * 0.4) + "px";
	if (el.style.height !== h) el.style.height = h;
}

// ---------- autocomplete ----------
function wordAtCursor() {
	const el = ta.value;
	const pos = el.selectionStart;
	const before = text.value.slice(0, pos);
	const m = /(\S*)$/.exec(before);
	return { word: m[1], start: pos - m[1].length, end: pos };
}

function candidates(word, start) {
	const b = props.buffer;
	if (start === 0 && word.startsWith("/")) {
		const q = word.slice(1).toLowerCase();
		return Object.entries(state.commands || {})
			.filter(([k]) => k.startsWith(q))
			.slice(0, 10)
			.map(([k, v]) => ({ label: "/" + k, insert: "/" + k + " ", hint: `${v.args} — ${v.help}` }));
	}
	if (word.startsWith(":") && word.length >= 3) {
		return searchEmoji(word.slice(1)).map((e) => ({ label: `${e.char}  :${e.name}:`, insert: e.char + " " }));
	}
	if (word.startsWith("#") && word.length >= 2) {
		const q = fold(word);
		return Object.values(state.buffers)
			.filter((x) => x.netId === b.netId && x.type === "channel" && fold(x.name).startsWith(q))
			.slice(0, 8)
			.map((x) => ({ label: x.name, insert: x.name + " " }));
	}
	if (word.length >= 1 && !word.startsWith("/")) {
		const q = fold(word.replace(/^@/, ""));
		const members = Object.keys(state.members[b.id] || {});
		const spoke = (state.messages[b.id] || []).slice(-200).map((m) => m.nick && fold(m.nick)).filter(Boolean).reverse(); // newest first
		// After @ on a phone the list is for browsing: everybody, to scroll through (no Tab key there)
		const all = word.startsWith("@") && touch;
		return matchNicks({ q, members, spoke, me: fold(net.value?.nick), dm: b.type === "query" ? fold(b.name) : null, all })
			.map((k) => {
				const u = getUser(b.netId, k);
				const nick = u?.nick || k;
				return { label: nick, user: u, nick, insert: nick + " " };
			});
	}
	return [];
}

function updateAutocomplete(force = false) {
	if (!ta.value) return;
	const { word, start, end } = wordAtCursor();
	const auto = word.startsWith("/") || (word.startsWith(":") && word.length >= 3) || word.startsWith("@") || (word.startsWith("#") && word.length >= 2);
	if (!force && !auto) {
		ac.value = null;
		return;
	}
	const items = candidates(word, start);
	ac.value = items.length ? { items, index: 0, start, end } : null;
}

// The @ button (phones): opens the list of nicks by putting an @ in the box, which the chosen nick replaces.
// Tapped again with nothing chosen, it takes the @ away.
const touch = isTouchDevice();
const atButton = computed(() => touch && state.prefs.nickButton !== false && props.buffer.type === "channel");
let atAdded = null; // where the button put its @
function toggleNicks() {
	const el = ta.value;
	if (!el) return;
	const open = ac.value?.items[0]?.nick && text.value[ac.value.start] === "@";
	if (open) {
		const at = ac.value.start;
		ac.value = null;
		if (atAdded !== at) return el.focus();
		atAdded = null;
		return putText(text.value.slice(0, at) + text.value.slice(at + 1), Math.max(at, el.selectionStart - 1));
	}
	const pos = el.selectionStart ?? text.value.length;
	const r = openNickAt(text.value, pos, (w) => candidates(w, 1).some((c) => c.nick));
	atAdded = r.at;
	putText(r.text, r.pos, true);
}
function putText(value, pos, list = false) {
	text.value = value;
	nextTick(() => {
		ta.value?.focus();
		ta.value?.setSelectionRange(pos, pos);
		onInput();
		if (!list) ac.value = null;
	});
}

function accept(item) {
	const a = ac.value;
	if (!a) return;
	text.value = text.value.slice(0, a.start) + item.insert + text.value.slice(a.end);
	ac.value = null;
	atAdded = null;
	nextTick(() => {
		const pos = a.start + item.insert.length;
		ta.value.setSelectionRange(pos, pos);
		ta.value.focus();
		autoSize();
	});
}

// ---------- word suggestions (lib/predict.js) ----------
const predictions = ref([]);
const predSel = ref(-1); // the suggestion chosen with → (Enter takes it), -1 for none
const ghostEl = ref(null);
const predictMode = computed(() => state.prefs.predictive || "off");
let dictionaryReady = false;
function updatePredictions() {
	const el = ta.value;
	if (predictMode.value === "off" || !el || ac.value || fix.value || el.selectionStart !== el.selectionEnd) {
		predictions.value = [];
		return;
	}
	const before = text.value.slice(0, el.selectionStart);
	predSel.value = -1;
	if (!dictionaryReady) ensureDictionary().then(() => !dictionaryReady && ((dictionaryReady = true), updatePredictions()));
	predictions.value = predictor.suggest(before, { limit: predictMode.value === "inline" ? 1 : 3 });
}
/** The rest of the best guess, shown greyed out after the cursor (inline mode). */
const ghost = computed(() => {
	const p = predictions.value[0];
	if (predictMode.value !== "inline" || !p || !ta.value || ta.value.selectionStart !== text.value.length) return "";
	const partial = /([\p{L}\p{M}'’-]*)$/u.exec(text.value)[1];
	return p.word.toLowerCase().startsWith(partial.toLowerCase()) ? p.word.slice(partial.length) : "";
});
watch(ghost, (g) => {
	if (!g) return;
	nextTick(() => {
		const el = ta.value;
		const gh = ghostEl.value;
		if (!el || !gh) return;
		const cs = getComputedStyle(el);
		for (const k of ["font", "letterSpacing", "wordSpacing", "lineHeight", "padding", "textIndent", "tabSize", "borderWidth"]) gh.style[k] = cs[k];
		gh.scrollTop = el.scrollTop;
	});
});
function usePrediction(i) {
	const p = predictions.value[i];
	const el = ta.value;
	if (!p || !el) return;
	predSel.value = -1;
	const pos = el.selectionStart;
	const before = applySuggestion(text.value.slice(0, pos), p.word);
	text.value = before + text.value.slice(pos).replace(/^ /, "");
	nextTick(() => {
		el.focus();
		el.setSelectionRange(before.length, before.length);
		autoSize();
		updatePredictions(); // what usually comes next
	});
}

// ---------- "Did you mean …?" ----------
/** What Orivel knows about this window and network, for judging typos. */
function fixContext() {
	const b = props.buffer;
	const nickOf = (k) => getUser(b.netId, k)?.nick || k;
	const members = b.type === "query" ? [b.name] : Object.keys(state.members[b.id] || {}).map(nickOf);
	return {
		commands: Object.keys(state.commands || {}),
		ircd: detectIrcd(net.value?.ircd),
		members,
		users: Object.values(state.users[b.netId] || {}).map((u) => u.nick),
		channels: Object.values(state.buffers).filter((x) => x.netId === b.netId && x.type === "channel").map((x) => x.name),
		me: net.value?.nick,
		fold,
	};
}
function applyFix() {
	if (!fix.value) return;
	text.value = fix.value.text;
	fix.value = null;
	nextTick(() => {
		ta.value?.focus();
		ta.value?.setSelectionRange(text.value.length, text.value.length);
		autoSize();
	});
}
function dismissFix() {
	sendAsTyped = fix.value?.original ?? null;
	fix.value = null;
}
// Editing the text makes the suggestion stale.
watch(text, (t) => {
	if (fix.value && t !== fix.value.original) fix.value = null;
	if (sendAsTyped !== null && t !== sendAsTyped) sendAsTyped = null;
});

// ---------- keyboard ----------
function wrapSelection(code) {
	const el = ta.value;
	const s = el.selectionStart;
	const e = el.selectionEnd;
	text.value = text.value.slice(0, s) + code + text.value.slice(s, e) + code + text.value.slice(e);
	nextTick(() => el.setSelectionRange(s + 1, e + 1));
}

function onKeydown(e) {
	// The strip with the cursor at the end of the text: → and ← step through it, Enter takes the
	// chosen one (instead of sending), Esc lets go. Anywhere else the arrows move the cursor.
	const atEnd = ta.value && ta.value.selectionStart === text.value.length && ta.value.selectionEnd === text.value.length;
	if (predictMode.value === "strip" && predictions.value.length && atEnd && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
		if (e.key === "ArrowRight") {
			e.preventDefault();
			predSel.value = Math.min(predSel.value + 1, predictions.value.length - 1);
			return;
		}
		if (e.key === "ArrowLeft" && predSel.value >= 0) {
			e.preventDefault();
			predSel.value--;
			return;
		}
		if (e.key === "Enter" && predSel.value >= 0 && !e.isComposing) {
			e.preventDefault();
			return usePrediction(predSel.value);
		}
		if (e.key === "Escape" && predSel.value >= 0) {
			e.stopPropagation();
			predSel.value = -1;
			return;
		}
	}
	if (fix.value && e.key === "Tab" && !e.shiftKey) {
		e.preventDefault();
		return applyFix();
	}
	if (fix.value && e.key === "Escape") {
		e.stopPropagation();
		return dismissFix();
	}
	if (ac.value) {
		if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
			e.preventDefault();
			if (e.key === "Tab" && ac.value.items.length === 1) return accept(ac.value.items[0]);
			ac.value.index = (ac.value.index + 1) % ac.value.items.length;
			return;
		}
		if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
			e.preventDefault();
			ac.value.index = (ac.value.index - 1 + ac.value.items.length) % ac.value.items.length;
			return;
		}
		if (e.key === "Enter") {
			e.preventDefault();
			return accept(ac.value.items[ac.value.index]);
		}
		if (e.key === "Escape") {
			ac.value = null;
			e.stopPropagation();
			return;
		}
	}
	if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
		e.preventDefault();
		updateAutocomplete(true);
		if (ac.value?.items.length === 1) accept(ac.value.items[0]);
		// No nick, channel or command to complete: Tab takes the first word suggestion.
		else if (!ac.value && predictions.value.length && !e.shiftKey) usePrediction(0);
		return;
	}
	if (e.key === "ArrowRight" && ghost.value && !e.shiftKey && !e.ctrlKey && !e.altKey) {
		e.preventDefault();
		return usePrediction(0);
	}
	const mod = e.ctrlKey || e.metaKey;
	if (mod && e.key === "b") return e.preventDefault(), wrapSelection("\x02");
	if (mod && e.key === "i") return e.preventDefault(), wrapSelection("\x1D");
	if (mod && e.key === "u") return e.preventDefault(), wrapSelection("\x1F");
	if (e.key === "Escape" && editing.value) {
		e.preventDefault();
		return cancelEdit();
	}
	if (e.key === "Escape" && replyTo.value) {
		state.ui.replyTo = null;
		e.stopPropagation();
		return;
	}
	if (e.key === "Enter" && !e.shiftKey && state.prefs.enterSends && !e.isComposing) {
		e.preventDefault();
		submit();
		return;
	}
	// ↑/↓ step through what was typed in this window only
	const history = state.inputHistory.filter((h) => h.b === props.buffer.id).map((h) => h.t);
	const browsing = historyPos >= 0 && text.value === recalled;
	if (!browsing) historyPos = -1;
	if (e.key === "ArrowUp" && (!text.value || browsing) && history.length && !e.shiftKey) {
		e.preventDefault();
		historyPos = Math.min(historyPos + 1, history.length - 1);
		recalled = text.value = history[history.length - 1 - historyPos];
		nextTick(() => {
			autoSize();
			ta.value?.setSelectionRange(text.value.length, text.value.length);
		});
	} else if (e.key === "ArrowDown" && browsing && !e.shiftKey) {
		e.preventDefault();
		historyPos--;
		recalled = text.value = historyPos >= 0 ? history[history.length - 1 - historyPos] : "";
		nextTick(autoSize);
	}
}

function submit() {
	text.value = dropButtonAt(text.value, atAdded, (w) => !!state.members[props.buffer.id]?.[fold(w)]);
	atAdded = null;
	if (editing.value) return submitEdit();
	let value = text.value;
	if (!value.trim()) return;
	// A likely typo: ask first. Pressing Enter again (or Esc, then Enter) sends it as typed.
	if (state.prefs.autocorrect !== false && sendAsTyped !== value && fix.value?.original !== value) {
		const s = suggestFix(value, fixContext());
		if (s && s.text !== value) {
			fix.value = { original: value, text: s.text, reason: s.reason };
			predictions.value = []; // one thing at a time: the "Did you mean" bar
			predSel.value = -1;
			return;
		}
	}
	fix.value = null;
	sendAsTyped = null;
	if (state.prefs.emojiShortcodes && !value.startsWith("/")) value = replaceShortcodes(value);
	const lines = value.split("\n").length;
	if (lines > 5 && !net.value?.features?.multiline && !value.startsWith("/")) {
		if (!confirm(t("This will send {lines} separate lines to {name}. Continue?", { lines, name: props.buffer.name }))) return;
	}
	sendText(props.buffer.id, value, replyTo.value?.id);
	send({ t: "history-add", text: text.value, bufId: props.buffer.id });
	historyPos = -1;
	recalled = null;
	text.value = "";
	predictions.value = []; // sent: nothing left to suggest for
	predSel.value = -1;
	state.ui.replyTo = null;
	saveDraft();
	clearTimeout(pausedTimer);
	typingState = "done";
	nextTick(autoSize);
}

// ---------- uploads ----------
// post: true  → each file is sent straight away as its own message (dropped on the chat)
// post: false → the link goes into the message box so you can add text and press Enter
async function handleFiles(files, { post = false } = {}) {
	if (!files?.length) return;
	if (!state.server.uploads) return toast(t("File uploads are disabled on this server"), "error");
	if (props.buffer.type === "server") post = false; // nobody to send it to
	const bufId = props.buffer.id;
	for (const f of [...files]) {
		const maxMB = state.server.uploadMaxMB;
		if (maxMB && f.size > maxMB * 1024 * 1024) {
			toast(t("{name} is {size} MB; the limit here is {max} MB", { name: f.name, size: Math.ceil(f.size / 1048576), max: maxMB }), "error");
			continue;
		}
		uploading.value++;
		try {
			const { url } = await uploadFile(f);
			if (post) sendText(bufId, url);
			else {
				text.value = (text.value ? text.value.replace(/\s*$/, " ") : "") + url + " ";
				saveDraft();
				nextTick(autoSize);
			}
		} catch (e) {
			toast(e.message, "error");
		} finally {
			uploading.value--;
		}
	}
	ta.value?.focus();
}

// ---------- voice notes (config "voiceNotes") ----------
// Tap the microphone, speak, tap the square: the recording is uploaded like any file and its link goes into the
// message box. mp4/AAC is preferred (plays everywhere, and is what iPhones record); Android Chrome falls back to WebM.
const MAX_VOICE_SECONDS = 300;
const recording = ref(false);
const recSeconds = ref(0);
let rec = null;
let recTimer = null;
const voiceOK = computed(() => !!(state.server.voiceNotes && state.server.uploads && typeof MediaRecorder !== "undefined" && navigator.mediaDevices?.getUserMedia));
function voiceFormat() {
	for (const [mime, ext] of [["audio/mp4", "m4a"], ["audio/webm;codecs=opus", "weba"], ["audio/webm", "weba"], ["audio/ogg;codecs=opus", "ogg"]]) {
		if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
	}
	return { mime: "", ext: "weba" };
}
function endRecording(send) {
	clearInterval(recTimer);
	if (!rec) return;
	rec.send = send;
	if (rec.mr.state !== "inactive") rec.mr.stop();
	else rec.stream.getTracks().forEach((tr) => tr.stop());
	recording.value = false;
}
async function toggleRecording() {
	if (recording.value) return endRecording(true);
	if (props.buffer.type === "server") return;
	let stream;
	try {
		stream = await navigator.mediaDevices.getUserMedia({ audio: true });
	} catch {
		return toast(t("Couldn't use the microphone: allow it for this site in your browser's settings"), "error");
	}
	const fmt = voiceFormat();
	const mr = new MediaRecorder(stream, fmt.mime ? { mimeType: fmt.mime } : undefined);
	const chunks = [];
	rec = { mr, stream, send: false };
	mr.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
	mr.onstop = async () => {
		stream.getTracks().forEach((tr) => tr.stop());
		const wanted = rec?.send;
		rec = null;
		if (!wanted || !chunks.length) return;
		const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
		const file = new File(chunks, `voice-${stamp}.${fmt.ext}`, { type: (fmt.mime || "audio/webm").split(";")[0] });
		if (state.prefs.voiceMode === "text" && state.server.speechToText) await speak(file);
		else await handleFiles([file]);
	};
	mr.start();
	recSeconds.value = 0;
	recording.value = true;
	recTimer = setInterval(() => {
		if (++recSeconds.value >= MAX_VOICE_SECONDS) endRecording(true);
	}, 1000);
}
// "Speech to text": the words go into the message box (nothing is sent until you press Enter).
const transcribing = ref(false);
async function speak(file) {
	transcribing.value = true;
	try {
		const words = await transcribeFile(file);
		if (!words) return toast(t("Couldn't hear any speech in that"), "error");
		text.value = (text.value ? text.value.replace(/\s*$/, " ") : "") + words;
		saveDraft();
		nextTick(autoSize);
	} catch (e) {
		toast(e.message, "error");
	} finally {
		transcribing.value = false;
	}
	ta.value?.focus();
}
onBeforeUnmount(() => endRecording(false));
const recClock = computed(() => Math.floor(recSeconds.value / 60) + ":" + String(recSeconds.value % 60).padStart(2, "0"));

defineExpose({ handleFiles });

// Dropping on the message box attaches (you still press Enter); dropping anywhere else in the chat sends
const dropHover = ref(false);
const emit = defineEmits(["drop-hover"]);
watch(dropHover, (v) => emit("drop-hover", v));
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
function onBoxDragOver(e) {
	if (!hasFiles(e)) return;
	e.preventDefault();
	e.stopPropagation();
	e.dataTransfer.dropEffect = "copy";
	dropHover.value = true;
}
function onBoxDrop(e) {
	dropHover.value = false;
	if (!hasFiles(e)) return; // dragged text: let the browser insert it as usual
	e.preventDefault();
	e.stopPropagation();
	window.dispatchEvent(new CustomEvent("orivel-drag-end"));
	handleFiles(e.dataTransfer.files);
	ta.value?.focus();
}

function onPaste(e) {
	const files = [...(e.clipboardData?.files || [])];
	if (files.length) {
		e.preventDefault();
		return handleFiles(files);
	}
	// A wall of text: offer to send it as a file and a link instead of flooding the channel
	const clip = e.clipboardData?.getData("text/plain") || "";
	if (state.server.uploads && props.buffer.type !== "server" && (clip.split("\n").length > 10 || clip.length > 2000)) {
		e.preventDefault();
		longPaste.value = { text: clip, lines: clip.split("\n").length };
	}
}
const longPaste = ref(null);
function pasteAsFile() {
	const p = longPaste.value;
	longPaste.value = null;
	handleFiles([new File([p.text], "paste.txt", { type: "text/plain;charset=utf-8" })]);
}
function pasteAsText() {
	const p = longPaste.value;
	longPaste.value = null;
	const el = ta.value;
	el.setRangeText(p.text, el.selectionStart, el.selectionEnd, "end");
	el.dispatchEvent(new Event("input"));
	el.focus();
}
// Typed on another device while this window isn't being typed in: show it here too
watch(
	() => state.drafts[props.buffer.id] || "",
	(v) => {
		if (v === text.value || editing.value || document.activeElement === ta.value) return;
		text.value = v;
		nextTick(autoSize);
	},
);

function insertFormat({ open, close }) {
	const el = ta.value;
	const s = el?.selectionStart ?? text.value.length;
	const e = el?.selectionEnd ?? s;
	const r = applyFormat(text.value, s, e, open, close);
	text.value = r.text;
	showFormat.value = false;
	nextTick(() => {
		el?.focus();
		el?.setSelectionRange(r.start, r.end);
	});
}
const preview = computed(() => hasFormatting(text.value));

function insertEmoji(em) {
	const el = ta.value;
	const s = el?.selectionStart ?? text.value.length;
	text.value = text.value.slice(0, s) + em + text.value.slice(s);
	showEmoji.value = false;
	nextTick(() => {
		el?.focus();
		el?.setSelectionRange(s + em.length, s + em.length);
	});
}

function onBlur() {
	setTimeout(() => {
		if (document.activeElement === ta.value) return; // straight back, as with the @ button
		ac.value = null;
		predictions.value = [];
	}, 150);
}
/** The caret moved without typing (arrows, Home/End, a click): suggestions follow it. */
function onCaretMove(e) {
	if (predSel.value >= 0 && (e?.key === "ArrowLeft" || e?.key === "ArrowRight")) return; // stepping through the strip
	if (!e || ["ArrowLeft", "ArrowRight", "Home", "End", "ArrowUp", "ArrowDown"].includes(e.key)) {
		// The completion list belongs to the word under the cursor: moving off it (→ to the end of the line,
		// a click elsewhere) closes it, so Enter sends instead of putting the old suggestion back.
		if (ac.value && e?.key !== "ArrowUp" && e?.key !== "ArrowDown") updateAutocomplete();
		updatePredictions();
	}
}

watch(replyTo, (r) => r && ta.value?.focus());
onMounted(() => {
	autoSize();
	// With several panes or windows open, only the current one takes the keyboard
	if (matchMedia("(pointer: fine)").matches && state.active === props.buffer.id) ta.value?.focus();
});
</script>

<template>
	<div class="composer-wrap">
		<div class="typing-line">
			<template v-if="typers.length">
				<span class="typing-dots"><i></i><i></i><i></i></span>
				<span>
					<b>{{ typers.slice(0, 3).join(", ") }}</b>{{ typers.length > 3 ? $t(" and {n} others", { n: typers.length - 3 }) : "" }}
					{{ typers.length === 1 ? "is" : "are" }} typing…
				</span>
			</template>
		</div>
		<div v-if="ac" class="autocomplete">
			<div v-for="(it, i) in ac.items" :key="it.label" class="ac-item" :class="{ sel: i === ac.index }" @mousedown.prevent="accept(it)">
				<Avatar v-if="it.nick" :nick="it.nick" :user="it.user" :size="22" />
				<span :style="it.nick ? { ...nickStyle(it.nick), fontWeight: 600 } : null">{{ it.label }}</span>
				<small v-if="it.hint">{{ it.hint }}</small>
				<small v-else-if="it.user?.meta?.['display-name']">{{ it.user.meta["display-name"] }}</small>
			</div>
		</div>
		<div class="composer" :class="{ 'drop-hover': dropHover }" @dragover="onBoxDragOver" @dragleave="!$event.currentTarget.contains($event.relatedTarget) && (dropHover = false)" @drop="onBoxDrop">
			<div v-if="dropHover" class="drop-hint">{{ $t("Drop to attach — add a message, then press Enter") }}</div>
			<div v-if="fix" class="replying fix-bar" role="status">
				<Icon name="sparkles" :size="15" />
				<span>
					{{ $t("Did you mean") }} <b class="fix-text">{{ fix.text }}</b>?
					<span class="faint">{{ fix.reason }} · {{ $t("Tab uses it · Enter sends it as typed · Esc") }}</span>
				</span>
				<button class="btn sm" @mousedown.prevent="applyFix">{{ $t("Use it") }}</button>
				<button class="icon-btn" style="width: 24px; height: 24px" :title="$t('Dismiss (Esc)')" @mousedown.prevent="dismissFix"><Icon name="x" :size="14" /></button>
			</div>
			<div v-if="longPaste" class="replying" style="flex-wrap: wrap; gap: 0.5em">
				<span class="grow">{{ $t("Long paste ({lines} lines). Send it as a text file? Anyone with the link can read it.", { lines: longPaste.lines }) }}</span>
				<button type="button" class="btn sm primary" @click="pasteAsFile">{{ $t("Upload as file") }}</button>
				<button type="button" class="btn sm" @click="pasteAsText">{{ $t("Paste as text") }}</button>
				<button type="button" class="btn sm ghost" @click="longPaste = null">{{ $t("Cancel") }}</button>
			</div>
			<div v-if="editing" class="replying editing">
				<Icon name="edit" :size="15" />
				<span><b>{{ $t("Editing your message") }}</b> <span class="faint">{{ $t("— Enter saves · Esc cancels · only Orivel users on this network see the change") }}</span></span>
				<button class="icon-btn" style="width: 24px; height: 24px" :title="$t('Cancel edit (Esc)')" @click="cancelEdit"><Icon name="x" :size="14" /></button>
			</div>
			<div v-else-if="replyTo" class="replying">
				<Icon name="reply" :size="15" />
				<span>{{ $t("Replying to") }} <b :style="{ color: nickColor(replyTo.nick) }">{{ replyTo.nick }}</b></span>
				<span class="snippet faint">{{ stripFormatting(replyTo.text) }}</span>
				<button class="icon-btn" style="width: 24px; height: 24px" :title="$t('Cancel reply (Esc)')" @click="state.ui.replyTo = null"><Icon name="x" :size="14" /></button>
			</div>
			<div v-if="predictMode === 'strip' && predictions.length" class="predict-strip" :aria-label="$t('Word suggestions')">
				<button
					v-for="(p, i) in predictions"
					:key="p.kind + p.word"
					class="predict-chip"
					:class="{ first: i === 0, fix: p.kind === 'fix', sel: i === predSel }"
					:title="(i === 0 ? $t('Tab, or → then Enter · ') : $t('→ then Enter · ')) + (p.kind === 'fix' ? 'spelling' : p.kind === 'case' ? $t('as it\'s usually written here') : p.kind === 'next' ? $t('usually comes next') : $t('complete the word'))"
					@mousedown.prevent="usePrediction(i)"
				>
					{{ p.word }}
				</button>
			</div>
			<div v-if="preview" class="replying format-preview" :title="$t('How your message will look')">
				<span class="faint">{{ $t("Preview") }}</span>
				<span class="snippet"><RichText :text="text" :net-id="buffer.netId" /></span>
			</div>
			<div class="composer-row" :class="{ 'with-at': atButton, 'no-text': !text.trim() }">
				<button v-if="state.server.uploads" class="icon-btn" :title="$t('Upload a file')" @click="fileInput.click()"><Icon name="paperclip" /></button>
				<button v-if="voiceOK && !recording" class="icon-btn mic-btn" :title="state.prefs.voiceMode === 'text' && state.server.speechToText ? $t('Record a voice note: it becomes text') : $t('Record a voice note')" @click="toggleRecording"><Icon name="mic" /></button>
				<template v-if="recording">
					<button class="icon-btn rec-stop" :title="$t('Stop and attach')" @click="toggleRecording"><Icon name="square" /></button>
					<span class="rec-clock">● {{ recClock }}</span>
					<button class="icon-btn" :title="$t('Cancel recording')" @click="endRecording(false)"><Icon name="x" /></button>
				</template>
				<input ref="fileInput" type="file" multiple hidden @change="handleFiles($event.target.files); $event.target.value = ''" />
				<div class="ta-wrap">
				<div v-if="ghost" ref="ghostEl" class="ta-ghost" aria-hidden="true"><span class="ta-ghost-typed">{{ text }}</span><span class="ta-ghost-rest">{{ ghost }}</span></div>
				<textarea
					ref="ta"
					v-model="text"
					rows="1"
					:placeholder="transcribing ? $t('Turning your voice into text…') : uploading ? $t('Uploading…') : placeholder"
					spellcheck="true"
					:autocapitalize="state.prefs.phoneCaps === false ? 'none' : 'sentences'"
					:autocorrect="state.prefs.phoneCaps === false ? 'off' : 'on'"
					enterkeyhint="send"
					@input="onInput"
					@keydown="onKeydown"
					@paste="onPaste"
					@click="(ac = null), updatePredictions()"
					@keyup="onCaretMove"
					@blur="onBlur"
				></textarea>
				</div>
				<button v-if="atButton" class="icon-btn" :class="{ active: ac?.items[0]?.nick }" :title="$t('Nicks in this channel')" :aria-label="$t('Nicks in this channel')" @mousedown.prevent @click="toggleNicks"><Icon name="at" /></button>
				<div ref="formatWrap" style="position: relative">
					<button class="icon-btn" :title="$t('Colours and styles')" @click="showFormat = !showFormat"><Icon name="palette" /></button>
					<FormatPicker v-if="showFormat" style="position: absolute; bottom: 42px; right: 0" @format="insertFormat" />
				</div>
				<div ref="emojiWrap" style="position: relative">
					<button class="icon-btn" :title="$t('Emoji')" @click="showEmoji = !showEmoji"><Icon name="smile" /></button>
					<EmojiPicker v-if="showEmoji" style="position: absolute; bottom: 42px; right: 0" @pick="insertEmoji" />
				</div>
				<button class="icon-btn send-btn" :title="$t('Send (Enter)')" :disabled="!text.trim()" @click="submit"><Icon name="send" /></button>
			</div>
		</div>
	</div>
</template>
