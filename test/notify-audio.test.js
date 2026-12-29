import { test } from "node:test";
import assert from "node:assert/strict";

// A browser-like AudioContext that starts suspended (no gesture yet) and only runs after resume()
let made = 0;
let lastOsc;
class FakeCtx {
	constructor() {
		made++;
		this.state = "suspended";
		this.currentTime = 0;
		this.destination = {};
		this.resumes = 0;
	}
	resume() {
		this.resumes++;
		this.state = "running";
		return Promise.resolve();
	}
	createOscillator() {
		const o = { frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (g) => g, start: (x) => (o.at = x), stop: (x) => (o.end = x) };
		lastOsc = o;
		return o;
	}
	createGain() {
		return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (d) => d };
	}
}
globalThis.AudioContext = FakeCtx;
const { playPing, installAudioUnlock } = await import("../client/src/lib/notify.js");

test("a suspended sound is woken before a ping, and the first gesture unlocks it", () => {
	const listeners = new Map();
	const target = {
		addEventListener: (e, f) => listeners.set(e, f),
		removeEventListener: (e) => listeners.delete(e),
	};
	installAudioUnlock(target);
	assert.deepEqual([...listeners.keys()].sort(), ["keydown", "pointerdown", "touchend"]);
	listeners.get("pointerdown")();
	assert.equal(made, 1);
	assert.equal(listeners.size, 0, "listeners go once the sound runs");
	playPing();
	assert.equal(made, 1, "one context for the page");
	assert.equal(lastOsc.at, 0, "starts at once, quietly");
	assert.ok(lastOsc.end > 0.6, "the audible tone comes after the lead-in, for a sleeping audio device");
});
