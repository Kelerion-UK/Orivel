// Security watch: is the runtime (Node.js, and the OpenSSL/SQLite built into it) and every
// production dependency free of known vulnerabilities?
//
// Two sources:
//   1. A floor table shipped with each Orivel release (works offline): the minimum versions
//      that fix every advisory known when the release was made.
//   2. Live data (when allowed): nodejs.org/dist/index.json (which releases are security
//      releases) and the npm registry's bulk advisory API for the exact dependency versions
//      installed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Minimum safe versions as of this release (2026-11-28). */
export const FLOOR = {
	node: {
		// Nov 11, 2026 security release: CVE-2026-123864 (https/TLS heap leak into responses),
		// CVE-2026-123872 (TLS 1.2 renegotiation servername change), CVE-2026-123877 …
		22: "22.23.5",
		24: "24.22.3",
		26: "26.13.1",
	},
	// Official end of life per major (after this: no more security fixes at all).
	nodeEol: { 20: "2026-04-30", 21: "2024-06-01", 22: "2027-04-30", 23: "2025-06-01", 24: "2028-04-30", 25: "2026-06-01", 26: "2029-04-30" },
	packages: {
		ws: { min: "8.21.0", why: "CVE-2026-48779 (memory-exhaustion DoS from tiny fragments), CVE-2026-45736 (uninitialised memory in close())" },
	},
};

export function cmp(a, b) {
	const pa = String(a).replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0);
	const pb = String(b).replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0);
	for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
	return 0;
}

/** Every installed production package and its version (from node_modules/.package-lock.json). */
export function installedPackages(root = ROOT) {
	const out = {};
	try {
		const lock = JSON.parse(fs.readFileSync(path.join(root, "node_modules", ".package-lock.json"), "utf8"));
		for (const [p, info] of Object.entries(lock.packages || {})) {
			if (!p.startsWith("node_modules/") || info.dev || !info.version) continue;
			const name = p.slice(p.lastIndexOf("node_modules/") + 13);
			(out[name] ||= new Set()).add(info.version);
		}
	} catch {
		for (const name of ["ws", "acme-client"]) {
			try {
				out[name] = new Set([JSON.parse(fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8")).version]);
			} catch {}
		}
	}
	return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}

/**
 * Returns { ok, findings: [{severity, what, fix}], checked: {...}, online }.
 * `online: false` uses only the floor table.
 */
export async function securityReport({ online = true, timeoutMs = 10000, root = ROOT } = {}) {
	const findings = [];
	const node = process.versions.node;
	const major = parseInt(node, 10);
	const checked = { node, openssl: process.versions.openssl, sqlite: process.versions.sqlite, packages: installedPackages(root) };

	// --- Node.js (OpenSSL, SQLite, llhttp, c-ares, undici are all built into it) ---
	const floor = FLOOR.node[major];
	const eolPast = FLOOR.nodeEol[major] && Date.parse(FLOOR.nodeEol[major]) < Date.now();
	const fixLine = "Install Node.js 26 LTS (supported until 2029-04) or 24 LTS (until 2028-04), then: sudo orivel restart";
	if (!floor && eolPast) findings.push({ severity: "high", what: `Node.js ${major} reached end of life on ${FLOOR.nodeEol[major]}${major % 2 ? " (odd-numbered lines are never LTS)" : ""}: it gets no security fixes`, fix: fixLine });
	else if (!floor) findings.push({ severity: "high", what: `Node.js ${node} is not a release line Orivel knows to be supported`, fix: fixLine });
	else if (cmp(node, floor) < 0) findings.push({ severity: "high", what: `Node.js ${node} is missing security fixes (need ≥ ${floor})`, fix: `Upgrade Node.js to ${floor} or later, then "sudo orivel restart"` });
	const eol = floor && FLOOR.nodeEol[major];
	if (eol) {
		const days = Math.round((Date.parse(eol) - Date.now()) / 86400_000);
		if (days < 0) findings.push({ severity: "high", what: `Node.js ${major} reached end of life on ${eol}: no more security fixes`, fix: "Move to a newer LTS line (24 or 26)" });
		else if (days < 150) findings.push({ severity: "low", what: `Node.js ${major} reaches end of life on ${eol} (${days} days)`, fix: "Plan a move to Node.js 24 LTS" });
	}
	if (process.config?.variables?.node_shared_openssl) {
		checked.sharedOpenssl = true;
		findings.push({ severity: "info", what: `This Node.js uses the system OpenSSL (${process.versions.openssl})`, fix: "OpenSSL fixes arrive through your OS updates (apt upgrade), then restart Orivel" });
	}

	// --- packages, offline floor ---
	for (const [name, f] of Object.entries(FLOOR.packages)) {
		for (const v of checked.packages[name] || []) {
			if (cmp(v, f.min) < 0) findings.push({ severity: "high", what: `${name} ${v} is vulnerable: ${f.why}`, fix: `Install an Orivel release with ${name} ≥ ${f.min}` });
		}
	}

	let onlineErrors = [];
	if (online) {
		const sig = () => AbortSignal.timeout(timeoutMs);
		// Node releases newer than ours on the same line that are flagged as security releases.
		try {
			const list = await (await fetch("https://nodejs.org/dist/index.json", { signal: sig() })).json();
			const line = list.filter((r) => parseInt(r.version.slice(1), 10) === major);
			const latest = line[0]?.version?.slice(1);
			checked.nodeLatest = latest;
			const missed = line.filter((r) => r.security && cmp(r.version, node) > 0).map((r) => r.version.slice(1));
			if (missed.length && !findings.some((f) => f.what.startsWith("Node.js " + node + " is missing")))
				findings.push({ severity: "high", what: `Node.js ${node}: newer security release(s) on this line: ${missed.join(", ")}`, fix: `Upgrade Node.js to ${latest}, then "sudo orivel restart"` });
			else if (latest && cmp(latest, node) > 0) findings.push({ severity: "info", what: `Node.js ${latest} is available (non-security update)`, fix: "Optional" });
		} catch (e) {
			onlineErrors.push("nodejs.org: " + (e.name === "TimeoutError" ? "timed out" : e.message));
		}
		// npm advisories for exactly what's installed.
		try {
			const res = await fetch("https://registry.npmjs.org/-/npm/v1/security/advisories/bulk", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(checked.packages),
				signal: sig(),
			});
			if (!res.ok) throw new Error("HTTP " + res.status);
			const adv = await res.json();
			for (const [name, list] of Object.entries(adv)) {
				for (const a of list) {
					findings.push({
						severity: a.severity === "critical" || a.severity === "high" ? "high" : a.severity === "moderate" ? "medium" : "low",
						what: `${name} ${checked.packages[name]?.join("/")}: ${a.title}${a.cves?.length ? " (" + a.cves.join(", ") + ")" : ""}`,
						fix: `Affected ${a.vulnerable_versions}; ${a.url || "see npm advisory"}`,
					});
				}
			}
		} catch (e) {
			onlineErrors.push("npm advisories: " + (e.name === "TimeoutError" ? "timed out" : e.message));
		}
	}
	const order = { high: 0, medium: 1, low: 2, info: 3 };
	findings.sort((a, b) => order[a.severity] - order[b.severity]);
	return { ok: !findings.some((f) => f.severity === "high" || f.severity === "medium"), findings, checked, online: online && !onlineErrors.length, onlineErrors, at: Date.now() };
}

export function formatReport(r) {
	const lines = [];
	lines.push(`Node.js ${r.checked.node}${r.checked.nodeLatest ? ` (latest on this line: ${r.checked.nodeLatest})` : ""} · OpenSSL ${r.checked.openssl}${r.checked.sharedOpenssl ? " (system)" : " (bundled)"} · SQLite ${r.checked.sqlite}`);
	const pk = r.checked.packages;
	const direct = ["ws", "acme-client"].filter((k) => pk[k]).map((k) => `${k}@${pk[k].join("/")}`);
	lines.push(`Packages: ${Object.keys(pk).length} in production (${direct.join(", ")}${r.online ? "; all checked against the npm advisory database" : ""})`);
	if (!r.findings.length) lines.push("✓ No known vulnerabilities.");
	for (const f of r.findings) lines.push(`${{ high: "✗ HIGH", medium: "! MEDIUM", low: "· low", info: "· info" }[f.severity]}  ${f.what}\n           → ${f.fix}`);
	if (r.onlineErrors?.length) lines.push(`(Couldn't check online: ${r.onlineErrors.join("; ")} — used the built-in table only.)`);
	return lines.join("\n");
}
