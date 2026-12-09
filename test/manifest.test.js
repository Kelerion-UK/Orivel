// Chrome on Android only installs Orivel as a real app (its own notifications, launcher dot) with PNG
// icons of at least 192 and 512 px; Android's themed icons use the monochrome one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "client", "public");

test("web manifest has installable PNG icons that exist", () => {
	const m = JSON.parse(fs.readFileSync(path.join(pub, "manifest.webmanifest"), "utf8"));
	assert.equal(m.display, "standalone");
	const png = m.icons.filter((i) => i.type === "image/png");
	for (const [size, purpose] of [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"], ["512x512", "monochrome"]]) {
		const icon = png.find((i) => i.sizes === size && i.purpose === purpose);
		assert.ok(icon, `${size} ${purpose} PNG icon`);
		const buf = fs.readFileSync(path.join(pub, icon.src));
		assert.equal(buf.readUInt32BE(16), Number(size.split("x")[0]), `${icon.src} is really ${size}`);
	}
	assert.ok(fs.existsSync(path.join(pub, "apple-touch-icon.png")));
});

test("the installed app's name is appLabel, else the installation's name; appLabel never changes name", async () => {
	const { OrivelServer } = await import("../server/index.js");
	const label = (config) => OrivelServer.prototype.appLabel.call({ config, appName: OrivelServer.prototype.appName.bind({ config }) });
	assert.equal(label({}), "Orivel");
	assert.equal(label({ name: "Example Chat" }), "Example Chat", "defaults to the installation's name");
	assert.equal(label({ name: "Example Chat", appLabel: "Chatty" }), "Chatty");
	assert.equal(label({ name: "Example Chat", appLabel: "  <b>Hi\n</b> " }), "bHi/b", "no markup or control characters");
	assert.equal(label({ name: "Example Chat", appLabel: "x".repeat(100) }).length, 40);
	assert.equal(OrivelServer.prototype.appName.call({ config: { name: "Example Chat", appLabel: "Chatty" } }), "Example Chat", "the name used on IRC is untouched");
});
