// The browser half of passkeys (Web Authentication). Needs HTTPS (or localhost) and a name, not an IP address.
const enc = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const passkeysSupported = () => !!window.PublicKeyCredential && !!window.AuthenticatorAttestationResponse?.prototype.getPublicKey && !/^[\d.]+$|:/.test(location.hostname);

export async function createPasskey(o) {
	const c = await navigator.credentials.create({
		publicKey: {
			challenge: dec(o.challenge),
			rp: { id: o.rpId, name: o.rpName },
			user: { id: dec(o.user.id), name: o.user.name, displayName: o.user.name },
			pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
			excludeCredentials: o.exclude.map((id) => ({ type: "public-key", id: dec(id) })),
			authenticatorSelection: { residentKey: "required", userVerification: "required" },
			attestation: "none",
		},
	});
	const r = c.response;
	return { id: c.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.getAuthenticatorData()), publicKey: enc(r.getPublicKey()), alg: r.getPublicKeyAlgorithm() };
}

export async function usePasskey(o) {
	const c = await navigator.credentials.get({ publicKey: { challenge: dec(o.challenge), rpId: o.rpId, userVerification: "required" } });
	const r = c.response;
	return { id: c.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature), userHandle: r.userHandle ? enc(r.userHandle) : "" };
}
