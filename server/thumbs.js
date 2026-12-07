// Server-side thumbnails (opt-in: config.json "thumbnails": true; needs the optional `sharp`
// package). Phones get a ~40 KB WebP instead of a multi-megabyte photo.
//
// Trade-off, stated plainly: decoding untrusted images moves that parsing from the browser's
// sandbox into the Orivel process (libvips). It's off by default; with it on, keep Orivel updated
// (`orivel security` checks sharp/libvips against the npm advisory database too).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

let sharpP = null;
export function getSharp() {
	sharpP ||= import("sharp")
		.then((m) => {
			const s = m.default;
			s.cache(false);
			s.concurrency(1);
			return s;
		})
		.catch(() => null);
	return sharpP;
}

const FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "heif", "tiff"]);
export const WIDTHS = [160, 320, 480, 640, 960, 1280];
export const bucketWidth = (w) => WIDTHS.find((x) => x >= w) || WIDTHS.at(-1);

export async function makeThumb(input, width) {
	const sharp = await getSharp();
	if (!sharp) throw new Error("sharp is not installed");
	const img = sharp(input, { limitInputPixels: 40_000_000, failOn: "error", animated: false, sequentialRead: true });
	const meta = await img.metadata();
	if (!FORMATS.has(meta.format)) throw new Error("unsupported image format " + meta.format);
	return img.rotate().resize({ width, height: width, fit: "inside", withoutEnlargement: true }).webp({ quality: 72, effort: 3 }).toBuffer();
}

export class ThumbCache {
	constructor(dir, maxBytes = 300 * 1048576) {
		this.dir = dir;
		this.maxBytes = maxBytes;
		this.inflight = new Map();
		fs.mkdirSync(dir, { recursive: true });
	}
	file(key) {
		return path.join(this.dir, crypto.createHash("sha256").update(key).digest("hex").slice(0, 40) + ".webp");
	}
	/** Cached bytes, or produce() them once even if many tabs ask at the same time. */
	async get(key, produce) {
		const f = this.file(key);
		try {
			const b = fs.readFileSync(f);
			const now = new Date();
			fs.utimesSync(f, now, now); // LRU by mtime
			return b;
		} catch {}
		if (this.inflight.has(f)) return this.inflight.get(f);
		const p = (async () => {
			const b = await produce();
			fs.writeFileSync(f + ".tmp", b);
			fs.renameSync(f + ".tmp", f);
			this.pruneSoon();
			return b;
		})().finally(() => this.inflight.delete(f));
		this.inflight.set(f, p);
		return p;
	}
	pruneSoon() {
		if (this.pruneTimer) return;
		this.pruneTimer = setTimeout(() => {
			this.pruneTimer = null;
			this.prune();
		}, 5000);
		this.pruneTimer.unref?.();
	}
	prune() {
		let files;
		try {
			files = fs.readdirSync(this.dir).filter((n) => n.endsWith(".webp")).map((n) => {
				const p = path.join(this.dir, n);
				const st = fs.statSync(p);
				return { p, size: st.size, t: st.mtimeMs };
			});
		} catch {
			return;
		}
		let total = files.reduce((a, f) => a + f.size, 0);
		files.sort((a, b) => a.t - b.t);
		for (const f of files) {
			if (total <= this.maxBytes * 0.8) break;
			fs.rmSync(f.p, { force: true });
			total -= f.size;
		}
	}
}
