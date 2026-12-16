// Brotli and gzip copies of the built web client (client/dist), made once at build time, so the server can
// send a compressed file without compressing on every request. A first visit fetches ~200 KB instead of ~600 KB.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DIST = path.join(import.meta.dirname, "../client/dist");
const TYPES = /\.(js|css|html|svg|json|webmanifest|txt|map)$/;
let n = 0;
for (const rel of fs.readdirSync(DIST, { recursive: true })) {
	const file = path.join(DIST, rel);
	if (!TYPES.test(file) || !fs.statSync(file).isFile()) continue;
	const raw = fs.readFileSync(file);
	if (raw.length < 1024) continue;
	fs.writeFileSync(file + ".br", zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }));
	fs.writeFileSync(file + ".gz", zlib.gzipSync(raw, { level: 9 }));
	n++;
}
console.log(`precompress: ${n} files`);
