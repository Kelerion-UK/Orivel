// 1:1 voice calls (server config "calls"). The audio is WebRTC straight between the two browsers, through the
// server's TURN relay; Orivel's server only passes the set-up messages (offer / answer / hang-up) between the two
// people. There is one call at a time. Candidates are gathered before the offer is sent, so a call needs just
// one message each way and nothing "trickles" afterwards.
import { reactive, shallowReactive } from "vue";
import { state, send, request, toast, callAllowed } from "../store.js";
import { fold } from "./format.js";
import { t } from "./i18n.js";
import { incomingAction, onLeave, ringMs } from "./call-rules.js";

export const call = reactive({ id: null, netId: null, peer: "", dir: "", status: "idle", muted: false, startedAt: 0, video: false, cameraOff: false, offeredVideo: false }); // status: idle | calling | ringing | connecting | active
export const media = shallowReactive({ local: null, remote: null }); // the video streams shown by CallVideo.vue
const BLANK = { id: null, netId: null, peer: "", dir: "", status: "idle", muted: false, startedAt: 0, video: false, cameraOff: false, offeredVideo: false };

let pc = null;
let local = null;
let audioEl = null;
let ice = null;
let offerIn = null; // the offer we're ringing for
let ringTimer = null;
let dropTimer = null;
let tone = null;
let wake = null;

const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function callsSupported() {
	return !!(state.server.calls && window.isSecureContext && window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);
}
/** Calls are for registered nicks: you need to be logged in to your services account on that network. */
export const canCallFrom = (netId) => !!state.networks[netId]?.account;
export const videoSupported = () => callsSupported() && !!state.server.callsVideo;

function signal(to, netId, sig) {
	return request({ t: "call-signal", netId, to, signal: sig });
}

function startTone(kind) {
	stopTone();
	try {
		const ctx = new (window.AudioContext || window.webkitAudioContext)();
		ctx.resume?.();
		const gain = ctx.createGain();
		gain.gain.value = 0;
		gain.connect(ctx.destination);
		const osc = ctx.createOscillator();
		osc.frequency.value = kind === "ring" ? 480 : 425;
		osc.connect(gain);
		osc.start();
		const pulse = () => {
			const n = ctx.currentTime;
			gain.gain.setValueAtTime(0, n);
			gain.gain.linearRampToValueAtTime(0.1, n + 0.03);
			gain.gain.setValueAtTime(0.1, n + 0.4);
			gain.gain.linearRampToValueAtTime(0, n + 0.45);
		};
		pulse();
		tone = { ctx, osc, iv: setInterval(pulse, kind === "ring" ? 1800 : 3000) };
	} catch {
		/* no sound: the banner is still there */
	}
}
function stopTone() {
	if (!tone) return;
	clearInterval(tone.iv);
	try {
		tone.osc.stop();
		tone.ctx.close();
	} catch {}
	tone = null;
}

/** Take the "X is calling" notification down once the call is answered, declined or over. */
function clearCallNotice() {
	navigator.serviceWorker?.ready?.then((r) => r.getNotifications({ tag: "orivel-call" }).then((l) => l.forEach((n) => n.close()))).catch(() => {});
}

function cleanup() {
	clearCallNotice();
	clearTimeout(ringTimer);
	clearTimeout(dropTimer);
	stopTone();
	try {
		pc?.close();
	} catch {}
	local?.getTracks().forEach((tr) => tr.stop());
	audioEl?.remove();
	wake?.release?.().catch?.(() => {});
	pc = local = audioEl = ice = offerIn = wake = null;
	media.local = media.remote = null;
	Object.assign(call, BLANK);
}

function finish(message, kind = "info") {
	cleanup();
	if (message) toast(message, kind);
}

async function microphone(video = false) {
	try {
		return await navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
			video: video ? { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 }, facingMode: "user" } : false,
		});
	} catch {
		throw new Error(video ? t("Couldn't use the camera and microphone: allow them for this site in your browser's settings") : t("Couldn't use the microphone: allow it for this site in your browser's settings"));
	}
}

/** Keep video inside what the server's relay is set up to carry (config calls.videoKbps). */
function capVideo() {
	for (const s of pc?.getSenders() || []) {
		if (s.track?.kind !== "video") continue;
		const p = s.getParameters();
		p.encodings = p.encodings?.length ? p.encodings : [{}];
		p.encodings[0].maxBitrate = (ice?.videoKbps || 600) * 1000;
		p.degradationPreference = "maintain-framerate";
		s.setParameters(p).catch(() => {});
	}
}

function gathered() {
	return new Promise((resolve) => {
		if (pc.iceGatheringState === "complete") return resolve();
		const done = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(done, 6000);
		pc.addEventListener("icegatheringstatechange", () => pc?.iceGatheringState === "complete" && done());
	});
}

function connect(id) {
	pc = new RTCPeerConnection({ iceServers: ice.iceServers, iceTransportPolicy: ice.relayOnly ? "relay" : "all", bundlePolicy: "max-bundle" });
	for (const tr of local.getTracks()) pc.addTrack(tr, local);
	media.local = local.getVideoTracks().length ? new MediaStream(local.getVideoTracks()) : null;
	pc.ontrack = (e) => {
		if (e.track.kind === "video") media.remote = e.streams[0] || new MediaStream([e.track]);
		audioEl ||= Object.assign(document.createElement("audio"), { autoplay: true, hidden: true });
		if (!audioEl.isConnected) document.body.append(audioEl);
		audioEl.srcObject = e.streams[0] || new MediaStream([e.track]);
		audioEl.play?.().catch(() => {});
	};
	pc.onconnectionstatechange = () => {
		if (call.id !== id || !pc) return;
		clearTimeout(dropTimer);
		if (pc.connectionState === "connected") {
			clearTimeout(ringTimer);
			stopTone();
			call.status = "active";
			call.startedAt = Date.now();
			capVideo();
			navigator.wakeLock?.request("screen").then((l) => (wake = l)).catch(() => {});
		} else if (pc.connectionState === "failed") {
			finish(t("The call couldn't connect"), "error");
		} else if (pc.connectionState === "disconnected") {
			dropTimer = setTimeout(() => call.id === id && endCall(t("The call was cut off")), 8000);
		}
	};
}

async function iceServers() {
	const r = await request({ t: "call-ice" });
	if (!r?.ok) throw new Error(r?.error || t("Calls aren't available here"));
	ice = r;
}

export async function startCall(netId, nick, video = false) {
	if (video && !videoSupported()) return toast(t("Video calls aren't available here"), "error");
	if (!canCallFrom(netId)) return toast(t("Calls are only for registered nicks: log in to your account first"), "error");
	if (!callsSupported()) return toast(t("Calls need a secure (HTTPS) page and a browser with microphone access"), "error");
	if (call.status !== "idle") return toast(t("You're already on a call"), "error");
	const id = newId();
	Object.assign(call, { ...BLANK, id, netId, peer: nick, dir: "out", status: "calling", video });
	try {
		await iceServers();
		const stream = await microphone(video);
		// Cancelled while the browser asked for the microphone, and maybe another call since: drop only this stream
		if (call.id !== id) return stream.getTracks().forEach((tr) => tr.stop());
		local = stream;
		connect(id);
		await pc.setLocalDescription(await pc.createOffer());
		await gathered();
		if (call.id !== id) return;
		const r = await signal(nick, netId, { id, k: "offer", sdp: pc.localDescription.sdp });
		if (!r?.ok) throw new Error(r?.error || t("Couldn't place the call"));
		startTone("ringback");
		ringTimer = setTimeout(() => call.id === id && endCall(t("{name} didn't answer", { name: nick })), (ice.ringSeconds || 45) * 1000);
	} catch (e) {
		if (call.id === id) finish(e.message, "error");
	}
}

/** Answer. withVideo: send your camera too (only if they offered video); otherwise it's audio only. */
export async function acceptCall(withVideo = true) {
	if (call.status !== "ringing" || !offerIn) return;
	const id = call.id;
	call.video = call.offeredVideo && withVideo && videoSupported();
	call.status = "connecting";
	clearCallNotice();
	clearTimeout(ringTimer);
	stopTone();
	try {
		await iceServers();
		const stream = await microphone(call.video);
		if (call.id !== id) return stream.getTracks().forEach((tr) => tr.stop());
		local = stream;
		connect(id);
		await pc.setRemoteDescription({ type: "offer", sdp: offerIn.sdp });
		if (!call.video) for (const tr of pc.getTransceivers()) if (tr.receiver.track.kind === "video") tr.direction = "inactive"; // audio only: no video either way
		await pc.setLocalDescription(await pc.createAnswer());
		await gathered();
		if (call.id !== id) return;
		const r = await signal(call.peer, call.netId, { id, k: "answer", sdp: pc.localDescription.sdp });
		if (!r?.ok) throw new Error(r?.error || t("Couldn't answer"));
		ringTimer = setTimeout(() => call.id === id && call.status !== "active" && finish(t("The call couldn't connect"), "error"), 25000);
	} catch (e) {
		if (call.id === id) {
			signal(call.peer, call.netId, { id, k: "end", reason: "failed" });
			finish(e.message, "error");
		}
	}
}

export function declineCall() {
	if (call.status !== "ringing") return;
	signal(call.peer, call.netId, { id: call.id, k: "decline" });
	cleanup();
}

/** Hang up (or cancel while it rings). */
export function endCall(message) {
	if (call.status === "idle") return;
	signal(call.peer, call.netId, { id: call.id, k: "end" });
	finish(typeof message === "string" ? message : "");
}

export function toggleCamera() {
	call.cameraOff = !call.cameraOff;
	local?.getVideoTracks().forEach((tr) => (tr.enabled = !call.cameraOff));
}

export function toggleMute() {
	call.muted = !call.muted;
	local?.getAudioTracks().forEach((tr) => (tr.enabled = !call.muted));
}

/** Who may ring you: Settings → Appearance → Voice calls. */
function allowed(netId, nick) {
	const who = state.prefs.callsFrom || "known";
	if (who === "everyone") return true;
	if (who === "nobody") return false;
	return callAllowed(netId, nick);
}

/** A call message from the server (the other person's offer, answer, decline or hang-up). */
export function onCallSignal(m) {
	const s = m.signal || {};
	if (s.k === "offer") {
		const act = incomingAction({ busy: call.status !== "idle", callsOn: !!state.server.calls, supported: callsSupported(), canCall: canCallFrom(m.netId), allowed: allowed(m.netId, m.from) });
		if (act === "busy") return signal(m.from, m.netId, { id: s.id, k: "busy" });
		if (act === "decline") return signal(m.from, m.netId, { id: s.id, k: "decline", reason: "unavailable" });
		if (act === "ignore") return;
		offerIn = s;
		Object.assign(call, { ...BLANK, id: s.id, netId: m.netId, peer: m.from, dir: "in", status: "ringing", offeredVideo: /^m=video /m.test(s.sdp || "") && !!state.server.callsVideo });
		startTone("ring");
		ringTimer = setTimeout(() => call.id === s.id && call.status === "ringing" && (signal(m.from, m.netId, { id: s.id, k: "decline", reason: "timeout" }), finish(t("Missed call from {name}", { name: m.from }))), ringMs(m.ring));
		if (document.hidden && state.prefs.notifyDesktop && typeof Notification !== "undefined" && Notification.permission === "granted") {
			try {
				new Notification(call.offeredVideo ? t("{name} is video calling", { name: m.from }) : t("{name} is calling", { name: m.from }), { tag: "orivel-call", requireInteraction: true });
			} catch {}
		}
		return;
	}
	if (call.id !== s.id) return;
	if (s.k === "answer" && call.status === "calling") {
		clearTimeout(ringTimer);
		stopTone();
		call.status = "connecting";
		pc.setRemoteDescription({ type: "answer", sdp: s.sdp }).catch(() => finish(t("The call couldn't connect"), "error"));
		ringTimer = setTimeout(() => call.id === s.id && call.status !== "active" && endCall(t("The call couldn't connect")), 25000);
	} else if (s.k === "decline") finish(s.reason === "unavailable" ? t("{name} can't take calls from you right now", { name: call.peer }) : t("{name} declined", { name: call.peer }));
	else if (s.k === "busy") finish(t("{name} is on another call", { name: call.peer }));
	else if (s.k === "end") finish(call.status === "ringing" ? t("Missed call from {name}", { name: call.peer }) : call.status === "active" ? t("Call ended") : "");
	else if (s.k === "taken" && call.status === "ringing") cleanup();
}

if (typeof window !== "undefined")
	window.addEventListener("pagehide", () => {
		const what = onLeave(call.status);
		if (what === "end") endCall();
		else if (what === "drop") cleanup();
	});
