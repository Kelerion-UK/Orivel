// Regenerates the PNG app icons in client/public from the artwork below (needs the optional `sharp`).
// Android (Chrome's installed app) and iOS want PNGs; "maskable" fills the whole adaptive-icon shape
// and "monochrome" is the outline Android uses for themed icons.
import sharp from "sharp";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "client", "public");
const defs = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b7cff"/><stop offset="1" stop-color="#3fd0c9"/></linearGradient></defs>`;
const bubble = (fill, dots) => `<path d="M14 18a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6H30l-10 9v-9a6 6 0 0 1-6-6z" fill="${fill}"/>` +
	(dots ? `<circle cx="25" cy="27" r="3" fill="${dots}"/><circle cx="32" cy="27" r="3" fill="${dots}"/><circle cx="39" cy="27" r="3" fill="${dots}"/>` : "");
// The bubble spans 14..50 x 12..51; centre it and scale it into the maskable safe zone (inner 80%).
const centred = (scale, inner) => `<g transform="translate(32 32) scale(${scale}) translate(-32 -31.5)">${inner}</g>`;

const svgs = {
	"icon-192.png": [192, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}<rect width="64" height="64" rx="16" fill="#11131a"/>${bubble("url(#g)", "#11131a")}</svg>`],
	"icon-512.png": [512, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}<rect width="64" height="64" rx="16" fill="#11131a"/>${bubble("url(#g)", "#11131a")}</svg>`],
	"icon-maskable-512.png": [512, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}<rect width="64" height="64" fill="#11131a"/>${centred(0.95, bubble("url(#g)", "#11131a"))}</svg>`],
	"icon-monochrome-512.png": [512, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><mask id="m"><rect width="64" height="64" fill="#000"/>${centred(1.05, bubble("#fff", "#000"))}</mask><rect width="64" height="64" fill="#fff" mask="url(#m)"/></svg>`],
	"apple-touch-icon.png": [180, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}<rect width="64" height="64" fill="#11131a"/>${centred(1.05, bubble("url(#g)", "#11131a"))}</svg>`],
};
for (const [name, [size, svg]] of Object.entries(svgs)) {
	await sharp(Buffer.from(svg), { density: (72 * size) / 64 }).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(out, name));
	console.log("wrote", name);
}
