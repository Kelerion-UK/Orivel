# Configuration

Every setting in `config.json`. Back to the [README](../README.md).


Data lives in `$ORIVEL_HOME` (default `~/.orivel`): `config.json`, `users/*.json` and `messages.sqlite`. On first run, `config.json` is created from [`defaults/config.json`](../defaults/config.json).

| Key | Meaning |
|---|---|
| `host`, `port` | Where to listen (default `0.0.0.0:9000`) |
| `publicUrl` | The public URL of your Orivel. Set this so uploaded avatars and files get links that other people can open. |
| `https.acme` | `{ "enabled": true, "domains": ["irc.example.com"], "email": "…" }` turns on automatic Let's Encrypt certificates (see below) |
| `https.key` / `https.cert` | Use your own certificate files (paths can be relative to the data directory). They are reloaded automatically when they change. |
| `https.redirectHttp` | `{ "enabled": true, "port": 80 }` adds a plain-HTTP listener that redirects to HTTPS (and answers ACME challenges) |
| `https.hsts` | Send `Strict-Transport-Security` (default `true`) |
| `uploads.enabled`, `uploads.maxSizeMB` | File and avatar uploads |
| `voiceNotes` | `true` adds a microphone button to the message box: record a voice note (up to 5 minutes), and it is uploaded like any file and plays inline. Needs `uploads.enabled` (and `guest.uploads` for guests) and HTTPS. Default `false`. |
| `speechToText` | Turns voice notes into text (needs `voiceNotes`). Off unless `"enabled": true` with `whisper` (path of [whisper.cpp](https://github.com/ggml-org/whisper.cpp)'s `whisper-cli`) and `model` (a ggml model file, such as `ggml-small.bin`). Also: `ffmpeg` (default `ffmpeg` on the PATH), `language` (`auto` or a code like `en`; a fixed language is faster), `threads` (2), `maxSeconds` (300), `maxQueue` (4 notes waiting) and `niceness` (10). Accounts only, never guests. Notes are processed one at a time at low priority, and the audio is deleted afterwards. Each user then picks "Send audio link" or "Speech to text" in Settings → Appearance. Rough cost: the `small` model needs about 0.8 GB of memory and a few seconds of CPU per 30 seconds of speech on a modern 2-thread allowance. |
| `calls` | Voice calls between two people using this Orivel server (default off). `{ "enabled": true, "turn": { "urls": ["turn:turn.example.com:3478?transport=udp", "turn:turn.example.com:3478?transport=tcp"], "secret": "…" } }`. Needs a TURN relay such as [coturn](https://github.com/coturn/coturn) set up with `use-auth-secret` and the same `static-auth-secret` (at least 16 characters); Orivel hands each caller a short-lived credential (`turn.ttlSeconds`, default 3600) made from it. `relayOnly` (default `true`) sends all call audio through the relay, so neither person sees the other's IP address; set `false` to allow direct connections. `ringSeconds` (45) is how long a call rings. `video` (default `false`) adds video calls: the relay then carries both people's video, so allow for the bandwidth (`videoKbps`, default 600, is the most each person's video may use; give coturn `max-bps` room for it, about 200000 bytes/s per call). Calls need HTTPS, work only between accounts on the same server and IRC network, need both people to be logged in to a registered nick (a services account), and are not available to guests. The audio is encrypted end to end and goes browser to browser through the relay; Orivel only passes the set-up messages. Each user chooses who can ring them in Settings → Appearance (people they've allowed from the right-click menu). Remember to restrict the relay: deny private address ranges (`denied-peer-ip`), disable the CLI and open only its listening and relay ports. |
| `prefetch.enabled` | Link previews, fetched server-side with SSRF protection |
| `prefetch.proxyImages` | Load avatars, preview images, video and audio through Orivel, so remote sites never see your users' IPs |
| `defaultNetwork.tlsServername` | Connect to `host` (for example an IRC server's own IP address) but check its TLS certificate as this name, such as the network's round-robin name. Only for the primary server, not the fallbacks. |
| `prefetch.maxSizeMB` | Hard limit (default 50) for any image/video/audio Orivel will relay. Users choose their own lower limit in Settings → Chat & media |
| `prefetch.allowPrivateAddresses` | Allow previews of LAN/loopback URLs (default false — leave off unless you trust every user) |
| `history.maxAgeDays` | Prune local logs (0 = keep forever) |
| `lockNetwork`, `defaultNetwork`, `presets` | Limit users to a single network, or pre-fill the quick-start buttons |
| `webirc` | `{ "irc.example.net": "password" }` to pass real user IPs to your own ircd |
| `layouts` | `true` (everyone) or `"registered"` (account users, and guests while logged in to their registered nick) offers Settings → Appearance → Windows: one conversation at a time (the default), **tiled** panes (drag a conversation onto a pane's edge to split it, drag the dividers to resize) or **floating** windows (move, resize, minimise, maximise, with a window bar). Each device chooses its own; phones always show one at a time. |
| `ctcpVersion` | The answer to CTCP VERSION. `{version}` is replaced with Orivel's version; `""` sends no answer. Guests use `guest.ctcpVersion` if it's set, otherwise this. A reload applies it. |
| `name` | Your installation's name, used everywhere people would otherwise see "Orivel": the page title, the installed app's name, the interface text, and the defaults for CTCP VERSION, the quit message and the IRC real name, plus the link-preview fetcher's User-Agent. CTCP CLIENTINFO lists `ORIVEL` only on networks that send over-IRC delete signals. Default `"Orivel"`. A reload applies it. |
| `appLabel` | The name under the icon when the web app is installed on a phone or desktop (the web manifest's `name` and `short_name`), if it should differ from `name`. Only that: `name` also reaches IRC (quit message, real name, CTCP VERSION), `appLabel` never does. Default: `name`. Already-installed apps pick up a change on the device's own schedule, or when reinstalled. |
| `title` | The name shown top-left and in the browser tab, if it should differ from `name` (guests: default the network's name) |
| `sourceUrl` | A link to your Orivel's source code, shown in Settings → Help & about. The licence (AGPL-3.0) requires it if you run a **modified** Orivel for other people; unset, no link is shown. |
| `debug.push` | `true` writes each push delivery and "conversation read" event to the system log, for troubleshooting. Off by default: those lines name the people you talk to and when you were active. Failures are always logged (without names). |
| `theme.default`, `theme.allowCustomCSS` | Instance theming policy |

### HTTPS without a reverse proxy

Orivel serves HTTPS itself. There are two ways to set it up.

**1. Automatic Let's Encrypt** (simplest). In `config.json`:

```json
"port": 443,
"https": {
  "acme": { "enabled": true, "domains": ["irc.example.com"], "email": "you@example.com" },
  "redirectHttp": { "enabled": true, "port": 80 }
}
```

- Orivel gets a certificate when it starts, using the http-01 challenge on port 80.
- It checks twice a day and renews certificates within 30 days of expiry, then swaps the new certificate in live.
- The domain must point at this server, and ports 80 and 443 must be reachable from the internet.
- Set `"staging": true` while testing, to avoid Let's Encrypt's rate limits.
- Certificates and the account key are stored in `tls/` inside the data directory.

**2. Your own certificate files** (certbot, an internal CA, a wildcard certificate…):

```json
"https": { "cert": "tls/fullchain.pem", "key": "tls/privkey.pem", "redirectHttp": { "enabled": true, "port": 80 } }
```

When the files change, Orivel swaps the new certificate in automatically (it checks every 30 seconds), and on every `systemctl reload orivel`, `orivel reload` or `SIGHUP`. Existing connections are not dropped. If a replacement file is broken or half-written, Orivel keeps serving the previous certificate and reports the error in `orivel status` and `orivel reload`.

With certbot, `deploy/certbot-deploy-hook.sh` (installed as `/usr/local/lib/orivel-certbot-hook`) copies renewed certificates to where the `orivel` user can read them and triggers a reload:

```sh
sudo certbot certonly --standalone -d irc.example.com --deploy-hook /usr/local/lib/orivel-certbot-hook
```

Ports below 1024 need `CAP_NET_BIND_SERVICE`. The installer enables it in the unit automatically when your config uses them.

### Behind a reverse proxy (optional)

If you'd rather terminate TLS in nginx, Caddy or similar, keep Orivel on plain HTTP and set `"trustProxy": true`. Orivel then takes the client's address from the **last** `X-Forwarded-For` entry, the one your proxy adds. Earlier entries come from the client and can't be trusted:

```nginx
location / {
    proxy_pass http://127.0.0.1:9000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1d;
}
```

## HTTPS without a reverse proxy

Orivel serves HTTPS itself. There are two ways to set it up.

**1. Automatic Let's Encrypt** (simplest). In `config.json`:

```json
"port": 443,
"https": {
  "acme": { "enabled": true, "domains": ["irc.example.com"], "email": "you@example.com" },
  "redirectHttp": { "enabled": true, "port": 80 }
}
```

- Orivel gets a certificate when it starts, using the http-01 challenge on port 80.
- It checks twice a day and renews certificates within 30 days of expiry, then swaps the new certificate in live.
- The domain must point at this server, and ports 80 and 443 must be reachable from the internet.
- Set `"staging": true` while testing, to avoid Let's Encrypt's rate limits.
- Certificates and the account key are stored in `tls/` inside the data directory.

**2. Your own certificate files** (certbot, an internal CA, a wildcard certificate…):

```json
"https": { "cert": "tls/fullchain.pem", "key": "tls/privkey.pem", "redirectHttp": { "enabled": true, "port": 80 } }
```

When the files change, Orivel swaps the new certificate in automatically (it checks every 30 seconds), and on every `systemctl reload orivel`, `orivel reload` or `SIGHUP`. Existing connections are not dropped. If a replacement file is broken or half-written, Orivel keeps serving the previous certificate and reports the error in `orivel status` and `orivel reload`.

With certbot, `deploy/certbot-deploy-hook.sh` (installed as `/usr/local/lib/orivel-certbot-hook`) copies renewed certificates to where the `orivel` user can read them and triggers a reload:

```sh
sudo certbot certonly --standalone -d irc.example.com --deploy-hook /usr/local/lib/orivel-certbot-hook
```

Ports below 1024 need `CAP_NET_BIND_SERVICE`. The installer enables it in the unit automatically when your config uses them.

## Behind a reverse proxy (optional)

If you'd rather terminate TLS in nginx, Caddy or similar, keep Orivel on plain HTTP and set `"trustProxy": true`. Orivel then takes the client's address from the **last** `X-Forwarded-For` entry, the one your proxy adds. Earlier entries come from the client and can't be trusted:

```nginx
location / {
    proxy_pass http://127.0.0.1:9000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1d;
}
```
