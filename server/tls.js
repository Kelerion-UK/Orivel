// Built-in HTTPS: certificate files (e.g. from certbot) hot-swapped on change/reload,
// or fully automatic Let's Encrypt certificates via ACME (http-01), plus an HTTP→HTTPS redirect.
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import http from "node:http";
import crypto from "node:crypto";

const RENEW_DAYS = 30;
const CHECK_EVERY = 12 * 3600_000;

export class TlsManager {
	constructor(server) {
		this.server = server;
		this.challenges = new Map(); // ACME http-01 token -> key authorization
		this.info = null; // details of the certificate currently served
		this.error = null;
		this.current = null; // { key, cert }
	}

	get cfg() {
		return this.server.config.https || {};
	}
	get home() {
		return this.server.home;
	}
	get acmeEnabled() {
		return !!this.cfg.acme?.enabled && (this.cfg.acme.domains || []).length > 0;
	}
	get filesConfigured() {
		return !!(this.cfg.key && this.cfg.cert);
	}
	/** Is HTTPS on for the main listener? */
	get enabled() {
		return this.acmeEnabled || this.filesConfigured;
	}
	get redirectPort() {
		const r = this.cfg.redirectHttp;
		if (r?.enabled) return r.port ?? 80;
		if (this.acmeEnabled) return r?.port ?? 80; // http-01 challenges need port 80
		return null;
	}

	resolve(p) {
		return path.isAbsolute(p) ? p : path.join(this.home, p);
	}

	acmePaths() {
		const dir = path.join(this.home, "tls");
		const primary = this.cfg.acme.domains[0].replace(/[^a-z0-9.-]/gi, "_");
		return { dir, account: path.join(dir, "acme-account.key"), key: path.join(dir, `${primary}.key`), cert: path.join(dir, `${primary}.crt`) };
	}

	/** Paths of the certificate we should be serving right now. */
	sourcePaths() {
		if (this.filesConfigured) return { key: this.resolve(this.cfg.key), cert: this.resolve(this.cfg.cert), source: "files" };
		if (this.acmeEnabled) {
			const p = this.acmePaths();
			return { key: p.key, cert: p.cert, source: "acme" };
		}
		return null;
	}

	/** Read + validate a key/cert pair. Throws with a readable message if unusable. */
	readPair(keyPath, certPath, source) {
		const key = fs.readFileSync(keyPath);
		const cert = fs.readFileSync(certPath);
		tls.createSecureContext({ key, cert }); // throws if the key doesn't match or PEM is broken
		const x = new crypto.X509Certificate(cert);
		const validTo = new Date(x.validTo);
		const info = {
			source,
			subject: x.subject.replace(/\n/g, ", "),
			names: (x.subjectAltName || "").split(", ").map((s) => s.replace(/^DNS:/, "")).filter(Boolean),
			issuer: (x.issuer.split("\n").find((l) => l.startsWith("O=")) || x.issuer.split("\n").find((l) => l.startsWith("CN=")) || x.issuer).replace(/^(O|CN)=/, ""),
			validFrom: new Date(x.validFrom).toISOString(),
			validTo: validTo.toISOString(),
			daysLeft: Math.floor((validTo - Date.now()) / 86400_000),
			fingerprint: x.fingerprint256,
			keyPath,
			certPath,
		};
		if (validTo < Date.now()) info.expired = true;
		return { key, cert, info };
	}

	/** Load the current certificate from disk into the live server. Returns a report entry. */
	load() {
		const src = this.sourcePaths();
		if (!src) return { changed: false };
		if (!fs.existsSync(src.key) || !fs.existsSync(src.cert)) {
			this.error = src.source === "acme" ? "waiting for the first Let's Encrypt certificate" : `certificate files not found (${src.cert}, ${src.key})`;
			return { changed: false, error: this.error };
		}
		try {
			const pair = this.readPair(src.key, src.cert, src.source);
			const changed = !this.info || pair.info.fingerprint !== this.info.fingerprint;
			if (changed) for (const srv of this.allServers()) srv.setSecureContext({ key: pair.key, cert: pair.cert });
			this.current = { key: pair.key, cert: pair.cert };
			this.info = pair.info;
			this.error = pair.info.expired ? "certificate has expired" : null;
			if (changed) console.log(`[tls] serving certificate for ${pair.info.names.join(", ") || pair.info.subject} (${src.source}, expires ${pair.info.validTo.slice(0, 10)}, ${pair.info.daysLeft} days left)`);
			return { changed, info: pair.info };
		} catch (e) {
			// Keep serving the previous certificate if the new one is broken/half-written.
			this.error = `could not load certificate: ${e.message}`;
			console.error(`[tls] ${this.error}${this.info ? " — still serving the previous certificate" : ""}`);
			return { changed: false, error: this.error };
		}
	}

	/** Options for https.createServer. Without a certificate yet, TLS handshakes fail until one is loaded. */
	serverOptions() {
		this.load();
		return this.current ? { ...this.current } : {};
	}

	/** Every HTTPS listener using this certificate (the main one, and the guest one if enabled). */
	allServers() {
		return [this.httpsServer, ...(this.extraServers || [])].filter(Boolean);
	}

	/** Another listener sharing the certificate (renewals are applied to it too). */
	attachExtra(srv) {
		(this.extraServers ||= new Set()).add(srv);
		if (this.current) srv.setSecureContext(this.current);
	}

	attach(httpsServer) {
		this.httpsServer = httpsServer;
		if (this.current) httpsServer.setSecureContext(this.current);
		this.watchFiles();
		if (this.acmeEnabled) {
			this.ensureAcme().catch(() => {});
			this.acmeTimer = setInterval(() => this.ensureAcme().catch(() => {}), CHECK_EVERY);
			this.acmeTimer.unref();
		}
	}

	/** Watch certificate files (certbot renewals etc.) and swap them in automatically. */
	watchFiles() {
		this.unwatch();
		const src = this.sourcePaths();
		if (!src || src.source !== "files") return;
		let t;
		const onChange = () => {
			clearTimeout(t);
			t = setTimeout(() => this.load(), 2000); // certbot writes key and cert separately
		};
		this.watched = [src.key, src.cert];
		for (const f of this.watched) fs.watchFile(f, { interval: 30_000 }, onChange);
	}

	unwatch() {
		for (const f of this.watched || []) fs.unwatchFile(f);
		this.watched = [];
	}

	/** Called on reload: re-read config-driven paths, reload certs, check ACME renewal. */
	reload() {
		this.watchFiles();
		const r = this.load();
		if (this.acmeEnabled) this.ensureAcme().catch(() => {});
		return r;
	}

	// ---------- ACME / Let's Encrypt ----------

	needsRenewal() {
		const p = this.acmePaths();
		if (!fs.existsSync(p.cert) || !fs.existsSync(p.key)) return true;
		try {
			const x = new crypto.X509Certificate(fs.readFileSync(p.cert));
			const names = (x.subjectAltName || "").split(", ").map((s) => s.replace(/^DNS:/, ""));
			if (this.cfg.acme.domains.some((d) => !names.includes(d))) return true; // domain list changed
			return new Date(x.validTo) - Date.now() < RENEW_DAYS * 86400_000;
		} catch {
			return true;
		}
	}

	async ensureAcme() {
		if (!this.acmeEnabled || this.acmeRunning) return;
		if (!this.needsRenewal()) return this.load();
		this.acmeRunning = true;
		const { domains, email, staging } = this.cfg.acme;
		const p = this.acmePaths();
		try {
			const acme = (await import("acme-client")).default;
			acme.setLogger(() => {});
			fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
			if (!fs.existsSync(p.account)) fs.writeFileSync(p.account, await acme.crypto.createPrivateKey(), { mode: 0o600 });
			const client = new acme.Client({
				directoryUrl: this.cfg.acme.directoryUrl || (staging ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production),
				accountKey: fs.readFileSync(p.account),
			});
			console.log(`[tls] requesting a ${staging ? "staging " : ""}Let's Encrypt certificate for ${domains.join(", ")}…`);
			const [key, csr] = await acme.crypto.createCsr({ commonName: domains[0], altNames: domains });
			const cert = await client.auto({
				csr,
				email: email || undefined,
				termsOfServiceAgreed: true,
				challengePriority: ["http-01"],
				challengeCreateFn: async (authz, challenge, keyAuthorization) => this.challenges.set(challenge.token, keyAuthorization),
				challengeRemoveFn: async (authz, challenge) => this.challenges.delete(challenge.token),
			});
			fs.writeFileSync(p.key + ".tmp", key, { mode: 0o600 });
			fs.writeFileSync(p.cert + ".tmp", cert, { mode: 0o600 });
			fs.renameSync(p.key + ".tmp", p.key);
			fs.renameSync(p.cert + ".tmp", p.cert);
			this.lastAcme = { ok: true, at: new Date().toISOString() };
			console.log("[tls] certificate issued");
			this.load();
		} catch (e) {
			this.lastAcme = { ok: false, at: new Date().toISOString(), error: e.message };
			this.error = `Let's Encrypt: ${e.message}`;
			console.error(`[tls] ACME failed: ${e.message} — retrying in 1 hour. Check that ${domains.join(", ")} resolve to this host and port ${this.redirectPort} is reachable.`);
			setTimeout(() => this.ensureAcme().catch(() => {}), 3600_000).unref();
		} finally {
			this.acmeRunning = false;
		}
	}

	// ---------- HTTP listener: ACME challenges + redirect to HTTPS ----------

	async startRedirect() {
		const port = this.redirectPort;
		if (port === null || !this.enabled) return;
		if (this.redirectServer && this.redirectServer.port === port) return;
		await this.stopRedirect();
		const httpsPort = this.server.config.port;
		const srv = http.createServer((req, res) => {
			const url = req.url || "/";
			const m = /^\/\.well-known\/acme-challenge\/([\w-]+)$/.exec(url);
			if (m) {
				const auth = this.challenges.get(m[1]);
				res.writeHead(auth ? 200 : 404, { "Content-Type": "text/plain" });
				return res.end(auth || "not found");
			}
			const host = (req.headers.host || this.cfg.acme?.domains?.[0] || "localhost").replace(/:\d+$/, "");
			const target = `https://${host}${httpsPort === 443 ? "" : ":" + httpsPort}${url}`;
			res.writeHead(301, { Location: target, "Content-Type": "text/plain" });
			res.end("Moved to " + target);
		});
		await new Promise((resolve, reject) => {
			srv.once("error", reject);
			srv.listen(port, this.server.config.host, resolve);
		}).catch((e) => {
			const hint = e.code === "EACCES" ? " (ports below 1024 need CAP_NET_BIND_SERVICE — see deploy/orivel.service)" : "";
			console.error(`[tls] could not open HTTP port ${port}: ${e.message}${hint}`);
			this.error = this.error || `HTTP port ${port} unavailable: ${e.code || e.message}`;
		});
		if (srv.listening) {
			srv.port = port;
			this.redirectServer = srv;
			console.log(`[tls] HTTP on port ${port} redirects to HTTPS${this.acmeEnabled ? " and answers ACME challenges" : ""}`);
		}
	}

	stopRedirect() {
		const srv = this.redirectServer;
		this.redirectServer = null;
		if (!srv) return Promise.resolve();
		const done = new Promise((r) => srv.close(r));
		srv.closeAllConnections?.();
		return done;
	}

	status() {
		if (!this.enabled) return { enabled: false };
		return {
			enabled: true,
			mode: this.filesConfigured ? "files" : "acme",
			redirectPort: this.redirectServer?.port || null,
			cert: this.info,
			error: this.error,
			acme: this.acmeEnabled ? { domains: this.cfg.acme.domains, staging: !!this.cfg.acme.staging, last: this.lastAcme || null } : null,
		};
	}

	close() {
		this.unwatch();
		clearInterval(this.acmeTimer);
		return this.stopRedirect();
	}
}
