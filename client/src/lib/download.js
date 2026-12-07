import { t } from "./i18n.js";
// Saving images (and other media) from chat.
// - With a "save folder" chosen in Settings (File System Access API: Chrome/Edge/Brave/Opera on HTTPS),
//   files are written straight into that folder.
// - Otherwise the browser's normal download is used (its downloads folder, or it asks — browser setting).

const DB = "orivel";
const STORE = "handles";

function idb(mode, fn) {
	return new Promise((resolve, reject) => {
		const open = indexedDB.open(DB, 1);
		open.onupgradeneeded = () => open.result.createObjectStore(STORE);
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const tx = open.result.transaction(STORE, mode);
			const req = fn(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(req?.result);
			tx.onerror = () => reject(tx.error);
		};
	});
}

/** Can this browser, on this page, write into a folder the user picks? */
export const folderSaveSupported = () => typeof window !== "undefined" && window.isSecureContext && "showDirectoryPicker" in window;

let cached; // the chosen folder, once loaded (undefined = not looked up yet)
export async function getSaveFolder() {
	if (!folderSaveSupported()) return null;
	if (cached !== undefined) return cached;
	try {
		cached = (await idb("readonly", (s) => s.get("saveFolder"))) || null;
	} catch {
		cached = null;
	}
	return cached;
}

/** Ask the user for a folder; remembered in this browser. Returns its name, or null if cancelled. */
export async function chooseSaveFolder() {
	try {
		const dir = await window.showDirectoryPicker({ id: "orivel-save", mode: "readwrite" });
		await idb("readwrite", (s) => s.put(dir, "saveFolder"));
		cached = dir;
		return dir.name;
	} catch (e) {
		if (e?.name === "AbortError") return null;
		throw e;
	}
}

export async function clearSaveFolder() {
	cached = null;
	try {
		await idb("readwrite", (s) => s.delete("saveFolder"));
	} catch {}
}

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg", "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3" };

/** A sensible file name from the original link (".../013(1).JPG" → "013(1).JPG"). */
export function fileNameFor(url, mime = "") {
	let name = "";
	try {
		const u = new URL(url, location.href);
		// links through Orivel's own proxy carry the original in ?url=
		const inner = u.searchParams.get("url");
		const p = inner ? new URL(inner).pathname : u.pathname;
		name = decodeURIComponent(p.split("/").filter(Boolean).pop() || "");
	} catch {}
	name = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "").slice(0, 120);
	const ext = EXT[mime.split(";")[0]];
	if (!name) name = "image-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
	if (ext && !/\.[a-z0-9]{2,5}$/i.test(name)) name += "." + ext;
	return name;
}

async function uniqueName(dir, name) {
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let i = 1; i < 1000; i++) {
		const candidate = i === 1 ? name : `${stem} (${i})${ext}`;
		try {
			await dir.getFileHandle(candidate); // exists → try the next name
		} catch {
			return candidate;
		}
	}
	return `${stem} (${Date.now()})${ext}`;
}

/**
 * Save a media file. `src` is what the page loads (Orivel's proxy or an upload); `original` is the link
 * as posted, used for the file name. Returns { folder, name } or { download: true, name }.
 */
export async function saveMedia(src, original = src) {
	const res = await fetch(src, { credentials: "same-origin" });
	if (!res.ok) throw new Error(res.status === 413 ? t("Too big for this server's media limit — use Open instead") : t("Couldn't fetch it ({status})", { status: res.status }));
	const blob = await res.blob();
	let name = fileNameFor(original, blob.type);

	const dir = await getSaveFolder();
	if (dir) {
		let perm = await dir.queryPermission?.({ mode: "readwrite" });
		if (perm !== "granted") perm = await dir.requestPermission?.({ mode: "readwrite" });
		if (perm === "granted") {
			name = await uniqueName(dir, name);
			const fh = await dir.getFileHandle(name, { create: true });
			const w = await fh.createWritable();
			await w.write(blob);
			await w.close();
			return { folder: dir.name, name };
		}
	}
	// Normal browser download
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = name;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
	return { download: true, name };
}
