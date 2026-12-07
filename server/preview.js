// Link previews: OpenGraph/Twitter cards for pages; type, size and dimensions for media;
// name and size for other files; click-to-play embeds for YouTube and Vimeo.
// Everything is fetched by the Orivel server (with SSRF protection), never by the browser.
import { safeFetch } from "./util.js";

const cache = new Map();
const MAX_CACHE = 3000;
const TTL_OK = 6 * 3600_000;
const TTL_FAIL = 10 * 60_000; // transient failures are retried soon
const PAGE_BYTES = 768_000; // enough for any <head>; bigger pages are cut short, not rejected
const MEDIA_SNIFF = 256_000; // enough to read image dimensions

// A numeric entity outside Unicode (&#99999999;) would make String.fromCodePoint throw
const codePoint = (n) => (n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\ufffd");
export function decodeEntities(s) {
	return s
		.replace(/&#(\d{1,8});/g, (_, n) => codePoint(parseInt(n, 10)))
		.replace(/&#x([0-9a-f]{1,8});/gi, (_, n) => codePoint(parseInt(n, 16)))
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&");
}

// Pages are hostile input: everything here is a plain forward search, so the time grows in step with
// the page. Patterns like /<meta\s+([^>]+?)>/ rescan to the end from every "<meta" when no ">"
// follows: a 768 KB page of "<meta x" took ~30 s, freezing the whole server (every user, every IRC
// connection) per link posted.
const MAX_TAG = 2048; // longer <meta> tags are skipped (also bounds the attribute pattern below)
export function metaTags(html) {
	const out = Object.create(null);
	const start = /<meta\s/gi;
	let m;
	while ((m = start.exec(html))) {
		const end = html.indexOf(">", m.index);
		if (end === -1) break; // no ">" anywhere after this: no more complete tags
		start.lastIndex = end + 1;
		if (end - m.index > MAX_TAG) continue;
		const inner = html.slice(m.index + 6, end).replace(/\/$/, "");
		const attrs = Object.create(null);
		inner.replace(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g, (_, k, __, a, b, c) => {
			attrs[k.toLowerCase()] = a ?? b ?? c ?? "";
		});
		const key = (attrs.property || attrs.name || "").toLowerCase();
		if (key && attrs.content && !(key in out)) out[key] = decodeEntities(attrs.content).trim();
	}
	return out;
}

/** The <title> text, found with forward searches only (see metaTags). */
export function titleOf(html) {
	const open = /<title\b/i.exec(html);
	if (!open) return null;
	const gt = html.indexOf(">", open.index);
	if (gt === -1) return null;
	const close = /<\/title\s*>/gi;
	close.lastIndex = gt + 1;
	const c = close.exec(html);
	return c ? html.slice(gt + 1, Math.min(c.index, gt + 1 + 4096)) : null;
}

/** Width/height from the first bytes of a PNG, GIF, JPEG or WebP (null if unknown). */
export function imageSize(b) {
	if (!b || b.length < 24) return null;
	// PNG
	if (b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
	// GIF
	if (b.toString("ascii", 0, 3) === "GIF") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
	// WebP
	if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
		const kind = b.toString("ascii", 12, 16);
		if (kind === "VP8X" && b.length >= 30) return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
		if (kind === "VP8 " && b.length >= 30) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
		if (kind === "VP8L" && b.length >= 25) {
			const bits = b.readUInt32LE(21);
			return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
		}
		return null;
	}
	// JPEG: walk the segments to the SOFn marker
	if (b[0] === 0xff && b[1] === 0xd8) {
		let i = 2;
		while (i + 9 < b.length) {
			if (b[i] !== 0xff) {
				i++;
				continue;
			}
			const marker = b[i + 1];
			if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
				i += 2;
				continue;
			}
			const len = b.readUInt16BE(i + 2);
			if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
				return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
			}
			i += 2 + len;
		}
	}
	return null;
}

/** YouTube / Vimeo links get a click-to-play embed (loaded only when the user clicks). */
export function embedFor(url) {
	let u;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	const host = u.hostname.replace(/^(www|m|music)\./, "");
	let id = null;
	if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
	else if (host === "youtube.com" || host === "youtube-nocookie.com") {
		if (u.pathname === "/watch") id = u.searchParams.get("v");
		else {
			const m = /^\/(?:shorts|embed|live|v)\/([\w-]{6,})/.exec(u.pathname);
			if (m) id = m[1];
		}
	}
	if (id && /^[\w-]{6,20}$/.test(id)) {
		const t = parseInt(u.searchParams.get("t") || u.searchParams.get("start") || "0", 10) || 0;
		return { provider: "youtube", id, src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1${t ? `&start=${t}` : ""}` };
	}
	if (host === "vimeo.com") {
		const m = /^\/(\d{5,})/.exec(u.pathname);
		if (m) return { provider: "vimeo", id: m[1], src: `https://player.vimeo.com/video/${m[1]}?autoplay=1&dnt=1` };
	}
	return null;
}

function filenameFrom(url, headers) {
	const cd = headers.get("content-disposition") || "";
	const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
	if (m) return decodeURIComponent(m[1] || m[2]);
	try {
		return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "") || null;
	} catch {
		return null;
	}
}

export async function getPreview(url, opts = {}) {
	const hit = cache.get(url);
	if (hit && Date.now() - hit.time < (hit.value.error ? TTL_FAIL : TTL_OK)) return hit.value;
	let value;
	try {
		value = await fetchPreview(url, opts);
	} catch (e) {
		value = { url, type: "none", error: e.message };
	}
	if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
	cache.set(url, { time: Date.now(), value });
	return value;
}

function totalSize(headers) {
	const range = /\/(\d+)\s*$/.exec(headers.get("content-range") || "");
	if (range) return parseInt(range[1], 10);
	const len = parseInt(headers.get("content-length") || "", 10);
	return Number.isFinite(len) ? len : null;
}

/** A playable card even when the video site blocks us or shows a consent page instead. */
function embedFallback(url, embed) {
	return {
		url,
		type: "link",
		title: embed.provider === "youtube" ? "YouTube video" : "Vimeo video",
		description: "",
		image: embed.provider === "youtube" ? `https://i.ytimg.com/vi/${embed.id}/hqdefault.jpg` : null,
		embed,
		siteName: embed.provider === "youtube" ? "YouTube" : "Vimeo",
	};
}

async function fetchPreview(url, opts) {
	const embed = embedFor(url);
	if (embed) {
		try {
			const p = await fetchPage(url, opts, embed);
			return p.type === "link" && p.title && !/^(before you continue|consent)/i.test(p.title) ? p : embedFallback(url, embed);
		} catch {
			return embedFallback(url, embed);
		}
	}
	return fetchPage(url, opts, null);
}

async function fetchPage(url, opts, embed) {
	const res = await safeFetch(url, {
		maxBytes: PAGE_BYTES,
		accept: "text/html,application/xhtml+xml,image/*,video/*,audio/*;q=0.8,*/*;q=0.5",
		allowPrivate: opts.allowPrivate,
	});
	if (res.status >= 400) return { url, type: "none", error: `HTTP ${res.status}` };
	const mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
	const size = totalSize(res.headers);

	if (mime.startsWith("image/")) {
		const dims = imageSize(res.body.subarray(0, MEDIA_SNIFF));
		return { url, type: "image", media: res.url, mime, size, ...(dims || {}) };
	}
	if (mime.startsWith("video/")) return { url, type: "video", media: res.url, mime, size };
	if (mime.startsWith("audio/")) return { url, type: "audio", media: res.url, mime, size };
	if (!mime.includes("html") && !mime.includes("xml")) {
		return { url, type: "file", mime: mime || "application/octet-stream", size, name: filenameFrom(res.url, res.headers) };
	}

	const html = res.body.toString("utf8");
	const meta = metaTags(html);
	const titleTag = titleOf(html);
	const title = meta["og:title"] || meta["twitter:title"] || (titleTag ? decodeEntities(titleTag).trim() : "");
	let image = meta["og:image:secure_url"] || meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || meta["twitter:image:src"] || null;
	if (image) {
		try {
			image = new URL(image, res.url).toString();
		} catch {
			image = null;
		}
	}
	if (embed && !image && embed.provider === "youtube") image = `https://i.ytimg.com/vi/${embed.id}/hqdefault.jpg`;
	const description = meta["og:description"] || meta["twitter:description"] || meta.description || "";
	if (!title && !description && !image) return { url, type: "none" };
	let video = meta["og:video:secure_url"] || meta["og:video:url"] || meta["og:video"] || null;
	if (video && !/\.(mp4|webm|ogv|mov)(\?|$)/i.test(video)) video = null;
	return {
		url,
		type: "link",
		title: title.slice(0, 300),
		description: description.slice(0, 500),
		image,
		imageWidth: parseInt(meta["og:image:width"], 10) || null,
		imageHeight: parseInt(meta["og:image:height"], 10) || null,
		video,
		embed,
		siteName: meta["og:site_name"] || new URL(res.url).hostname.replace(/^www\./, ""),
		themeColor: meta["theme-color"] || null,
	};
}
