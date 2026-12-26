import dns from "node:dns/promises";
import dnsCb from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export { globToRegExp } from "./glob.js";

const V4_BLOCKED = [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
	["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
	["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const V6_BLOCKED = [
	["::", 128], ["::1", 128], ["::", 96] /* IPv4-compatible */, ["64:ff9b:1::", 48] /* local-use NAT64 (RFC 8215) */, ["100::", 64], ["2001::", 32] /* Teredo */, ["2001:db8::", 32],
	["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
];
const blocked = new net.BlockList();
for (const [a, p] of V4_BLOCKED) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of V6_BLOCKED) blocked.addSubnet(a, p, "ipv6");

/** The 16 bytes of an IPv6 address (any textual form). */
function v6bytes(ip) {
	let s = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
	const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
	if (v4) {
		const [a, b, c, d] = v4[1].split(".").map(Number);
		s = s.slice(0, -v4[1].length) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
	}
	const [head, tail] = s.includes("::") ? s.split("::") : [s, null];
	const h = head ? head.split(":") : [];
	const t = tail ? tail.split(":") : [];
	const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
	const out = Buffer.alloc(16);
	groups.slice(0, 8).forEach((g, i) => out.writeUInt16BE(parseInt(g || "0", 16) & 0xffff, i * 2));
	return out;
}

/**
 * True for anything that isn't a public unicast address: loopback, private, link-local, CGNAT,
 * multicast, documentation ranges — including IPv4 hidden inside IPv6 (::ffff:7f00:1,
 * NAT64 64:ff9b::/96, 6to4 2002::/16).
 */
export function isPrivateAddress(ip) {
	if (net.isIPv4(ip)) return blocked.check(ip, "ipv4");
	if (!net.isIPv6(ip)) return true; // not an IP at all: refuse
	const b = v6bytes(ip);
	const v4 = (o) => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
	if (b.subarray(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return isPrivateAddress(v4(12)); // ::ffff:a.b.c.d
	if (b.readUInt32BE(0) === 0x0064ff9b && b.subarray(4, 12).every((x) => x === 0)) return isPrivateAddress(v4(12)); // NAT64
	if (b.readUInt16BE(0) === 0x2002) return isPrivateAddress(v4(2)); // 6to4
	const norm = [...Array(8)].map((_, i) => b.readUInt16BE(i * 2).toString(16)).join(":");
	return blocked.check(norm, "ipv6");
}

/** dns.lookup that refuses private addresses — used at connect time, so a second DNS answer can't differ. */
export function guardedLookup(allowPrivate) {
	return (hostname, options, cb) => {
		dnsCb.lookup(hostname, { ...options, all: true }, (err, addrs) => {
			if (err) return cb(err);
			const ok = allowPrivate ? addrs : addrs.filter((a) => !isPrivateAddress(a.address));
			if (!ok.length) return cb(Object.assign(new Error("Refusing to fetch a private address"), { code: "EPRIVATE" }));
			if (options.all) return cb(null, ok);
			cb(null, ok[0].address, ok[0].family);
		});
	};
}

/** Resolve a URL's host and refuse private targets (SSRF guard). */
export async function assertPublicUrl(urlString, { allowPrivate = false } = {}) {
	const url = new URL(urlString);
	if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http(s) URLs are allowed");
	if (url.username || url.password) throw new Error("URLs with credentials are not fetched");
	if (allowPrivate) return url;
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
	if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("Refusing to fetch a private address");
	return url;
}

// Link previews identify as a preview fetcher, under the installation's name (config "name", see setFetchName)
let UA = "Mozilla/5.0 (compatible; OrivelIRC/1.0; +link-preview)";
export function setFetchName(name) {
	UA = name && name !== "Orivel" ? `Mozilla/5.0 (compatible; link-preview; ${String(name).replace(/[^\w .-]/g, "").slice(0, 40)})` : "Mozilla/5.0 (compatible; OrivelIRC/1.0; +link-preview)";
}

/**
 * fetch() with SSRF checks on every redirect hop and a timeout covering the whole download.
 *  - default: reads up to maxBytes; larger bodies are cut short (truncated: true), not an error
 *  - stream: true → returns as soon as headers arrive, with the body as a web stream and abort()
 *  - headers: extra request headers (e.g. Range)
 */
export async function safeFetch(urlString, { maxBytes = 2_000_000, timeout = 10_000, accept = "*/*", headers = {}, stream = false, allowPrivate = false } = {}) {
	let url = urlString;
	const lookup = guardedLookup(allowPrivate);
	for (let hop = 0; hop < 6; hop++) {
		const u = await assertPublicUrl(url, { allowPrivate }); // literal IPs and early refusal
		const ctrl = new AbortController();
		let timer = setTimeout(() => ctrl.abort(), timeout);
		let res;
		try {
			// node:http(s) with our own lookup: the address is checked when the socket connects,
			// so DNS can't hand us a public address for the check and a private one for the fetch.
			res = await new Promise((resolve, reject) => {
				const req = (u.protocol === "https:" ? https : http).request(
					u,
					{
						method: "GET",
						lookup,
						signal: ctrl.signal,
						headers: { "user-agent": UA, accept, "accept-language": "en", ...headers },
						maxHeaderSize: 32 * 1024,
					},
					resolve,
				);
				req.on("error", reject);
				req.end();
			});
		} catch (e) {
			clearTimeout(timer);
			throw new Error(ctrl.signal.aborted ? "Timed out" : e.code === "EPRIVATE" ? e.message : e.code || e.message);
		}
		const hdrs = new Headers();
		for (const [k, v] of Object.entries(res.headers)) hdrs.set(k, Array.isArray(v) ? v.join(", ") : String(v));
		if (res.statusCode >= 300 && res.statusCode < 400 && hdrs.get("location")) {
			clearTimeout(timer);
			res.destroy();
			url = new URL(hdrs.get("location"), u).toString();
			continue;
		}
		if (stream) {
			clearTimeout(timer); // the caller controls the body's lifetime
			return { status: res.statusCode, headers: hdrs, url: u.toString(), body: res, abort: () => ctrl.abort() };
		}
		const chunks = [];
		let total = 0;
		let truncated = false;
		try {
			for await (const value of res) {
				if (total + value.length > maxBytes) {
					chunks.push(value.subarray(0, maxBytes - total));
					total = maxBytes;
					truncated = true;
					res.destroy();
					break;
				}
				total += value.length;
				chunks.push(value);
			}
		} catch (e) {
			if (!ctrl.signal.aborted) throw e;
			truncated = true; // timed out mid-body: use what we have
		} finally {
			clearTimeout(timer);
		}
		return { status: res.statusCode, headers: hdrs, body: Buffer.concat(chunks), url: u.toString(), truncated };
	}
	throw new Error("Too many redirects");
}

/** A short device label from a User-Agent, e.g. "Chrome on Android". */
export function deviceLabel(ua) {
	ua = String(ua || "");
	const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
	const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "device";
	return `${br} on ${os}`;
}

export function debounce(fn, ms) {
	let t;
	return (...a) => {
		clearTimeout(t);
		t = setTimeout(() => fn(...a), ms);
	};
}

/** Sliding-window rate check: `max` events per `ms`, kept in `map` under `key`. */
export function rateOk(map, key, max, ms, now = Date.now()) {
	const list = (map.get(key) || []).filter((t) => now - t < ms);
	const ok = list.length < max;
	if (ok) list.push(now);
	map.set(key, list);
	return ok;
}

/** Automatic backups beyond the newest `keep`, oldest first by their date. "lumen-backup-": from before the rename. */
export function oldBackups(names, keep = 7) {
	const stamp = (n) => n.replace(/^(orivel|lumen)-backup-/, "");
	return names
		.filter((n) => /^(orivel|lumen)-backup-\d{4}-\d\d-\d\d-.*\.tar\.gz$/.test(n))
		.sort((a, b) => stamp(a).localeCompare(stamp(b)))
		.slice(0, -keep);
}

/**
 * Copy a live SQLite database to `dest` as one consistent snapshot. SQLite's online backup copies a
 * few pages per step by default and starts again from page 1 whenever another connection writes
 * between steps. With the server writing messages all the time, a 9 GB history could loop for hours,
 * rewriting gigabytes and starving the server of disk (26 Dec 2026). Copying every page in one step
 * holds a single read transaction instead: in WAL mode the server keeps writing meanwhile, and the
 * copy is the database as it was when the step began.
 */
export async function snapshotDb(src, dest) {
	const { DatabaseSync, backup } = await import("node:sqlite");
	const db = new DatabaseSync(src, { readOnly: true });
	try {
		await backup(db, dest, { rate: 2147483647 }); // node:sqlite has no -1 ("all pages"); this is every page there could be
	} finally {
		db.close();
	}
}

/**
 * Could two Orivel connections be on the same IRC network? Only if they connect to the same host name
 * (or the administrator has said two names are one network: config `sameNetwork`). What a server calls
 * itself (ISUPPORT NETWORK) proves nothing: anyone can run a server that claims to be any network.
 */
export function sameNetworkHost(hostA, hostB, groups = []) {
	const a = String(hostA || "").toLowerCase();
	const b = String(hostB || "").toLowerCase();
	if (!a || !b) return false;
	if (a === b) return true;
	if (!Array.isArray(groups)) return false;
	return groups.some((g) => Array.isArray(g) && g.map((h) => String(h).toLowerCase()).includes(a) && g.map((h) => String(h).toLowerCase()).includes(b));
}
