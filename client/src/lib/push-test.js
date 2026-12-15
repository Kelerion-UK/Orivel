import { t } from "./i18n.js";

/**
 * The Test button: checks each link in the chain and says which one is broken. Resolves to
 * { ok, text } in plain words: permission → this device's subscription → the server's copy →
 * the push service → this device receiving it → showing it.
 */
export async function diagnosePush({ state, req, currentSubscription, sw = globalThis.navigator?.serviceWorker, permission = globalThis.Notification?.permission, waitMs = 10000 }) {
	const perm = permission;
	if (perm !== "granted")
		return { ok: false, text: t("Notifications aren't allowed for this site on this device ({state}). On an installed phone app, it's the app's own notification setting.", { state: perm || "unsupported" }) };
	const sub = await currentSubscription();
	if (!sub) return { ok: false, text: t("This device has no push subscription (the browser ended it). Turn push off and on again.") };
	if (!(state.pushDevices || []).some((d) => d.endpoint === sub.endpoint)) return { ok: false, text: t("The server doesn't know this device's subscription. Turn push off and on again.") };
	const arrived = new Promise((resolve) => {
		const on = (e) => {
			if (e.data?.type !== "push-test-result") return;
			sw.removeEventListener("message", on);
			resolve(e.data);
		};
		sw?.addEventListener("message", on);
		setTimeout(() => (sw?.removeEventListener("message", on), resolve(null)), waitMs);
	});
	const r = (await req({ t: "push-test", endpoint: sub.endpoint })) || { ok: false, error: t("The server didn't answer.") };
	if (!r.ok) {
		const st = r.results?.map((x) => x.status || x.error).join(", ");
		if (r.results?.some((x) => x.gone)) return { ok: false, text: t("The push service says this subscription has ended ({codes}). Turn push off and on again.", { codes: st }) };
		return { ok: false, text: r.error || t("The push service refused it ({codes})", { codes: st }) };
	}
	const got = await arrived;
	if (!got) return { ok: false, text: t("The push service accepted it, but this device hadn't received it after {s} seconds. Phones can hold pushes back (battery saving, data saver); check again in a minute.", { s: waitMs / 1000 }) };
	if (!got.shown) return { ok: false, text: t("This device received it but couldn't show it: {error}", { error: got.error || got.permission }) };
	return { ok: true, text: t("Received and shown on this device ✓") };
}
