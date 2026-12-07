import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const root = fileURLToPath(new URL(".", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export default defineConfig({
	root,
	plugins: [vue()],
	// Baked into the web client so it can tell when the server has been upgraded under it.
	define: { __ORIVEL_VERSION__: JSON.stringify(version) },
	build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 800 },
	server: {
		port: 5173,
		proxy: {
			"/api": "http://localhost:9000",
			"/img": "http://localhost:9000",
			"/uploads": "http://localhost:9000",
			"/ws": { target: "ws://localhost:9000", ws: true },
		},
	},
});
