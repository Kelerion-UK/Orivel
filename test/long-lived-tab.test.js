// A tab may stay open for months, and the first load should be small: these guard the 1.5.99 fixes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { OrivelServer, loadConfig } from "../server/index.js";
import { Predictor } from "../client/src/lib/predict.js";

const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "../client/src", f), "utf8");

test("stores that grew forever are capped or swept", () => {
	const s = src("store.js");
	assert.match(s, /learnedIds\.size >= 100_000\) learnedIds\.clear\(\)/);
	assert.match(s, /setInterval\(sweepStale, 600_000\)/);
	assert.match(s, /delete users\[k\]/); // people who left every shared channel and weren't seen for a day
	assert.match(s, /delete state\.whois\[k\]/); // old WHOIS cards, except the open one
	assert.match(s, /markRaw\(m\)/); // messages aren't deep-tracked
});

test("the next-word table only grows with the capped word list", () => {
	const p = new Predictor();
	for (let i = 0; i < 70_000; i++) p.learn(`w${i} x${i}`, 1);
	assert.ok(p.learned.size <= 60_000);
	assert.ok(p.next.size <= p.learned.size);
});

test("a chat window adds no screen-size listener of its own", () => {
	assert.doesNotMatch(src("components/ChatView.vue"), /matchMedia\(/);
});

test("occasional dialogs load when first opened", () => {
	const a = src("App.vue");
	for (const c of ["SettingsModal", "SearchModal", "ChannelBrowser", "NetworkForm", "NetworkInfo"]) assert.match(a, new RegExp(`const ${c} = defineAsyncComponent\\(\\(\\) => import\\("\\./components/${c}\\.vue"\\)\\)`), c);
});

test("built files are sent precompressed when the browser takes it", async (t) => {
	const assets = path.join(import.meta.dirname, "../client/dist/assets");
	const js = fs.existsSync(assets) && fs.readdirSync(assets).find((f) => /^index-.*\.js$/.test(f) && fs.existsSync(path.join(assets, f + ".br")));
	if (!js) return t.skip("client not built");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "orivel-cz-"));
	const server = new OrivelServer({ ...loadConfig(home), port: 0, host: "127.0.0.1", securityCheck: false });
	const { port } = await server.listen();
	const get = (enc) => new Promise((res, rej) => http.get({ port, host: "127.0.0.1", path: "/assets/" + js, headers: enc ? { "accept-encoding": enc } : {} }, (r) => { const b = []; r.on("data", (d) => b.push(d)).on("end", () => res({ h: r.headers, n: Buffer.concat(b).length })); }).on("error", rej));
	try {
		const raw = await get(null);
		assert.equal(raw.h["content-encoding"], undefined);
		const br = await get("gzip, deflate, br");
		assert.equal(br.h["content-encoding"], "br");
		assert.ok(br.n < raw.n / 2);
		assert.equal((await get("gzip")).h["content-encoding"], "gzip");
		assert.equal((await get("br;q=0, gzip")).h["content-encoding"], "gzip");
		assert.match(br.h.vary || "", /Accept-Encoding/);
	} finally {
		await server.close();
	}
});
