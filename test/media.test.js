import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { imageSize, embedFor } from "../server/preview.js";
import { OrivelServer, loadConfig } from "../server/index.js";
import { hashPassword } from "../server/auth.js";
import { UserSession } from "../server/session.js";

// --- synthetic media headers (the server never decodes pixels, only headers) ---
function png(w, h, totalBytes = 0) {
	const b = Buffer.alloc(Math.max(33, totalBytes));
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
	b.writeUInt32BE(13, 8);
	b.write("IHDR", 12, "ascii");
	b.writeUInt32BE(w, 16);
	b.writeUInt32BE(h, 20);
	return b;
}
function jpeg(w, h) {
	// SOI, APP0 (len 16), SOF0 (len 17)
	const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
	const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
	return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(64)]);
}

test("image dimensions from headers", () => {
	assert.deepEqual(imageSize(png(2000, 1000)), { width: 2000, height: 1000 });
	assert.deepEqual(imageSize(jpeg(1920, 1080)), { width: 1920, height: 1080 });
	const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x40, 0x01, 0xf0, 0x00]), Buffer.alloc(20)]);
	assert.deepEqual(imageSize(gif), { width: 320, height: 240 });
	assert.equal(imageSize(Buffer.from("not an image at all, sorry")), null);
});

test("YouTube and Vimeo links become click-to-play embeds", () => {
	assert.equal(embedFor("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42").src, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=42");
	assert.equal(embedFor("https://youtu.be/dQw4w9WgXcQ").id, "dQw4w9WgXcQ");
	assert.equal(embedFor("https://www.youtube.com/shorts/abcDEF12345").id, "abcDEF12345");
	assert.equal(embedFor("https://vimeo.com/76979871").provider, "vimeo");
	assert.equal(embedFor("https://example.com/watch?v=x"), null);
});

test("previews: large images, video with seeking, files, pages, uploads, and the size cap", async () => {
	const BIG = 3 * 1048576;
	const VIDEO = Buffer.alloc(2 * 1048576, 7);
	const site = http.createServer((req, res) => {
		const u = req.url;
		if (u === "/big.png") return res.writeHead(200, { "content-type": "image/png", "content-length": BIG }), res.end(png(4000, 3000, BIG));
		if (u === "/huge.png") return res.writeHead(200, { "content-type": "image/png", "content-length": 8 * 1048576 }), res.end(png(9000, 9000, 8 * 1048576));
		if (u === "/doc.pdf") return res.writeHead(200, { "content-type": "application/pdf", "content-length": 120000 }), res.end(Buffer.alloc(120000));
		if (u === "/clip.mp4") {
			const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
			if (m) {
				const start = +m[1];
				const end = m[2] ? +m[2] : VIDEO.length - 1;
				res.writeHead(206, { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${VIDEO.length}`, "content-length": end - start + 1, "accept-ranges": "bytes" });
				return res.end(VIDEO.subarray(start, end + 1));
			}
			return res.writeHead(200, { "content-type": "video/mp4", "content-length": VIDEO.length, "accept-ranges": "bytes" }), res.end(VIDEO);
		}
		if (u === "/page") {
			// a big page: the useful <head> comes first, then lots of body
			const head = `<html><head><title>T</title><meta property="og:title" content="A big page"><meta property="og:image" content="/big.png"><meta property="og:description" content="desc"></head><body>`;
			return res.writeHead(200, { "content-type": "text/html" }), res.end(head + "x".repeat(2_000_000));
		}
		if (u === "/redirect") return res.writeHead(302, { location: "/big.png" }), res.end();
		res.writeHead(404).end();
	});
	await new Promise((r) => site.listen(0, "127.0.0.1", r));
	const sitePort = site.address().port;
	const S = (p) => `http://127.0.0.1:${sitePort}${p}`;

	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-media-"));
	const config = { ...loadConfig(home), port: 0, host: "127.0.0.1", prefetch: { enabled: true, proxyImages: true, maxSizeMB: 5, allowPrivateAddresses: true } };
	UserSession.create(path.join(home, "users"), "u", hashPassword("pw123456"));
	const server = new OrivelServer(config);
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	try {
		const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "u", password: "pw123456" }) });
		const cookie = login.headers.get("set-cookie").split(";")[0];
		const get = (p, h = {}) => fetch(base + p, { headers: { cookie, ...h } });
		const preview = async (url) => (await get("/api/preview?url=" + encodeURIComponent(url))).json();

		// 3 MB image: used to fail (512 KB limit); now previews with size and dimensions
		let p = await preview(S("/big.png"));
		assert.equal(p.type, "image");
		assert.equal(p.size, BIG);
		assert.equal(p.width, 4000);
		assert.equal(p.height, 3000);
		assert.ok(p.media.startsWith("/media?url="), "served through Orivel's proxy");
		assert.equal(p.serverMaxMB, 5);
		let r = await get(p.media);
		assert.equal(r.status, 200);
		assert.equal((await r.arrayBuffer()).byteLength, BIG);

		// redirects are followed
		assert.equal((await preview(S("/redirect"))).width, 4000);

		// over the server cap (5 MB): preview says how big; the proxy refuses
		p = await preview(S("/huge.png"));
		assert.equal(p.size, 8 * 1048576);
		assert.equal((await get(p.media)).status, 413);

		// video: proxied with Range so seeking works
		p = await preview(S("/clip.mp4"));
		assert.equal(p.type, "video");
		r = await get(p.media, { range: "bytes=1000-1999" });
		assert.equal(r.status, 206);
		assert.equal(r.headers.get("content-range"), `bytes 1000-1999/${VIDEO.length}`);
		assert.equal((await r.arrayBuffer()).byteLength, 1000);

		// other files: a file card with name and size
		p = await preview(S("/doc.pdf"));
		assert.equal(p.type, "file");
		assert.equal(p.name, "doc.pdf");
		assert.equal(p.size, 120000);

		// a 2 MB page still previews (only the head is needed)
		p = await preview(S("/page"));
		assert.equal(p.type, "link");
		assert.equal(p.title, "A big page");
		assert.ok(p.image.startsWith("/img?url="));
		assert.equal(p.thumb, `/thumb?card=1&w=320&src=${encodeURIComponent(S("/big.png"))}`, "the card's small picture");

		// our own uploads preview straight from disk, and support Range
		const up = await (await fetch(base + "/api/upload", { method: "POST", headers: { cookie, "x-filename": "pic.png" }, body: png(640, 480, 5000) })).json();
		p = await preview(base + up.path);
		assert.equal(p.local, true);
		assert.equal(p.width, 640);
		assert.equal(p.media, up.path.replace("pic.png", encodeURIComponent("pic.png")));
		r = await fetch(base + up.path, { headers: { range: "bytes=0-9" } });
		assert.equal(r.status, 206);
		assert.equal((await r.arrayBuffer()).byteLength, 10);

		// failures are retried after a short time, not cached for hours
		p = await preview(S("/missing"));
		assert.equal(p.type, "none");
	} finally {
		await server.close();
		site.close();
	}
});

test("YouTube links stay playable even when the page can't be fetched", async () => {
	const { getPreview } = await import("../server/preview.js");
	// .invalid never resolves, like a blocked/consent-walled page
	const p = await getPreview("https://www.youtube.com/watch?v=dQw4w9WgXcQ&from=orivel-test", {});
	assert.equal(p.type, "link");
	assert.equal(p.embed.provider, "youtube");
	assert.match(p.image, /i\.ytimg\.com\/vi\/dQw4w9WgXcQ/);
});

test("thumbnails: uploads come back as small WebP; off unless enabled", async () => {
	const fsm = await import("node:fs");
	const osm = await import("node:os");
	const pathm = await import("node:path");
	const { OrivelServer, loadConfig } = await import("../server/index.js");
	const { UserSession } = await import("../server/session.js");
	const { hashPassword } = await import("../server/auth.js");
	const sharp = (await import("sharp")).default;
	const home = fsm.mkdtempSync(pathm.join(osm.tmpdir(), "orivel-thumb-"));
	loadConfig(home);
	UserSession.create(pathm.join(home, "users"), "t", hashPassword("pw"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false, thumbnails: true, uploads: { enabled: true } });
	const { port } = await server.listen();
	const base = `http://127.0.0.1:${port}`;
	try {
		const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#3366cc" } }).jpeg({ quality: 95 }).toBuffer();
		let r = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ username: "t", password: "pw" }) });
		const cookie = r.headers.get("set-cookie").split(";")[0];
		r = await fetch(base + "/api/upload", { method: "POST", headers: { cookie, "x-filename": "photo.jpg" }, body: big });
		const up = await r.json();
		r = await fetch(`${base}/thumb?w=600&src=${encodeURIComponent(up.path)}`, { headers: { cookie } });
		assert.equal(r.status, 200);
		assert.equal(r.headers.get("content-type"), "image/webp");
		const thumb = Buffer.from(await r.arrayBuffer());
		const meta = await sharp(thumb).metadata();
		assert.equal(meta.width, 640, "bucketed to 640 wide");
		assert.ok(thumb.length < big.length / 10, `${thumb.length} vs ${big.length}`);
		r = await fetch(`${base}/thumb?w=600&src=${encodeURIComponent(up.path)}`);
		assert.equal(r.status, 404, "needs a login");
		r = await fetch(`${base}/thumb?w=600&src=${encodeURIComponent("/uploads/../../etc/passwd")}`, { headers: { cookie } });
		assert.equal(r.status, 404);
		server.config.thumbnails = false;
		r = await fetch(`${base}/thumb?w=600&src=${encodeURIComponent(up.path)}`, { headers: { cookie } });
		assert.equal(r.status, 404, "off by default");
		// Link-card pictures are always made small, even with "thumbnails" off.
		r = await fetch(`${base}/thumb?card=1&w=1280&src=${encodeURIComponent(up.path)}`, { headers: { cookie } });
		assert.equal(r.status, 200);
		assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width, 320, "card pictures are 320px, whatever w says");
		r = await fetch(`${base}/thumb?card=1&src=${encodeURIComponent(up.path)}`);
		assert.equal(r.status, 404, "card pictures need a login too");
	} finally {
		await server.close();
	}
});
