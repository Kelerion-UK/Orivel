// The decisions about an incoming call, kept free of the browser and the store so they can be tested.

/**
 * What this window does with an offer. Every window of the person called gets it, and the server tells the
 * others to stop ringing as soon as one of them answers or declines: so only reasons that hold for the whole
 * account may decline. A window that just can't do calls itself (plain http, no microphone API) stays quiet
 * and leaves it to the others; if none can, the caller hears no answer.
 */
export function incomingAction({ busy, callsOn, supported, canCall, allowed }) {
	if (busy) return "busy";
	if (!callsOn || !canCall || !allowed) return "decline";
	if (!supported) return "ignore";
	return "ring";
}

/** Closing or reloading a window: hang up a call it's on, but a call that is only ringing still rings elsewhere. */
export const onLeave = (status) => (status === "idle" ? "none" : status === "ringing" ? "drop" : "end");

/** How long to ring: the server's calls.ringSeconds, sent with the offer (older servers don't: 45 s). */
export const ringMs = (seconds) => (Number(seconds) > 0 ? Math.min(120, Number(seconds)) : 45) * 1000;
