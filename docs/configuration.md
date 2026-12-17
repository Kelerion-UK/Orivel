# Configuration

The settings most installations need. Everything else (reverse proxies, WEBIRC, calls, voice notes, guest limits, signing keys and so on) is in [Advanced configuration](advanced-configuration.md). Back to the [README](../README.md).

Data lives in `$ORIVEL_HOME` (default `~/.orivel`; `/var/lib/orivel` when installed as a service): `config.json`, `users/*.json` and `messages.sqlite`. On first run, `config.json` is created from [`defaults/config.json`](../defaults/config.json).

**Applying a change:** `sudo systemctl reload orivel` (or `orivel reload`). Nobody is disconnected. A reload applies everything except `host`, `port` and turning HTTPS on or off, which need `sudo systemctl restart orivel`. If `config.json` has a JSON error, the reload says so and the old settings stay in use.

## The basics

| Key | Meaning |
|---|---|
| `host`, `port` | Where to listen (default `0.0.0.0:9000`). |
| `publicUrl` | The address people use to reach your Orivel, such as `https://irc.example.com`. Set it so uploaded avatars and files get links that other people can open. |
| `name` | Your installation's name, used wherever people would otherwise see "Orivel": the page title, the installed app, the interface text, and the defaults for the quit message, IRC real name and CTCP VERSION. Default `"Orivel"`. |
| `title` | The name shown top-left and in the browser tab, if it should differ from `name`. |
| `admins` | Accounts told about new Orivel releases in the web app, such as `["yourname"]` (see [Updates](#updates)). Default `[]`. |
| `uploads.enabled`, `uploads.maxSizeMB` | Let people upload files and avatars. People can see and delete their own uploads in Settings → Account. |
| `uploads.maxAgeDays` | Delete uploaded files older than this (default `0`, kept until their uploader deletes them). Avatars are never removed. |
| `prefetch.enabled` | Link previews, fetched by Orivel itself, with protection against reaching your internal network. |
| `prefetch.proxyImages` | Load avatars, preview images, video and audio through Orivel, so other sites never see your users' IP addresses. |
| `signIn.maxIdleDays` | Sign a browser out after this many days without use (default `90`; `0` keeps sign-ins until someone signs them out). An open window counts as use. |
| `history.maxAgeDays` | Delete stored messages older than this (`0` keeps them forever). |
| `history.encrypt` | Encrypt stored messages: `"off"` (default), `"server"` or `"account"`. It has real downsides (no recovery, much slower search): read [Encrypted message history](advanced-configuration.md#encrypted-message-history) first. |
| `logs.text` | Also write plain-text logs (default `true`); see [History and logs](history-and-logs.md#text-logs). |
| `defaultNetwork` | The network new users start with: `{ "name": "Example Chat", "host": "irc.example.net", "port": 6697, "tls": true, "autojoin": ["#chat"] }`. |
| `lockNetwork` | `true` limits everyone to `defaultNetwork` (they can't add other networks). |
| `presets` | Extra networks offered as one-click choices when someone adds a network. |
| `guest` | A public, no-account web chat on a second port: `{ "enabled": true, "port": 5001, "channels": ["#chat"] }`. See [Guest web chat](administration.md#guest-web-chat); its limits are in [Advanced configuration](advanced-configuration.md#guest-web-chat). |
| `theme.default` | The theme new users start with, such as `"midnight"` or `"daylight"`. |

## HTTPS

Orivel serves HTTPS itself. If you'd rather put nginx or Caddy in front, see [Behind a reverse proxy](advanced-configuration.md#behind-a-reverse-proxy).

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

When the files change, Orivel swaps the new certificate in automatically (it checks every 30 seconds), and on every reload. Existing connections are not dropped. If a replacement file is broken or half-written, Orivel keeps serving the previous certificate and reports the error in `orivel status` and `orivel reload`.

With certbot, `deploy/certbot-deploy-hook.sh` (installed as `/usr/local/lib/orivel-certbot-hook`) copies renewed certificates to where the `orivel` user can read them and triggers a reload:

```sh
sudo certbot certonly --standalone -d irc.example.com --deploy-hook /usr/local/lib/orivel-certbot-hook
```

| Key | Meaning |
|---|---|
| `https.acme` | `{ "enabled": true, "domains": […], "email": "…", "staging": false }`: automatic Let's Encrypt certificates. |
| `https.cert`, `https.key` | Your own certificate files (paths can be relative to the data directory). |
| `https.redirectHttp` | `{ "enabled": true, "port": 80 }` adds a plain-HTTP listener that redirects to HTTPS and answers Let's Encrypt's checks. |
| `https.hsts` | Send `Strict-Transport-Security` (default `true`). |

Ports below 1024 need `CAP_NET_BIND_SERVICE`. The installer enables it in the unit automatically when your config uses them.

## Updates

These live in `/etc/orivel/update.json`, not `config.json`: the file is owned by root, so the Orivel service can never change what it trusts. Change them with the commands rather than by hand, so the timer follows (details in [New releases](administration.md#new-releases-a-notice-or-automatic-updates)).

| Key | Command | Meaning |
|---|---|---|
| `updateCheck` | `sudo orivel update-check on` / `off` | Look for new releases on GitHub and say so: in the journal, in `orivel status`, and in the web app for the accounts in `admins`. Default on. |
| `autoUpdate` | `sudo orivel auto-update on` / `off` | Also install them, without disconnecting anyone. Signed releases only. Default off. |
| `checkEvery` | `sudo orivel auto-update on 6h` | How often to check: `1m`, `30m`, `6h`, `1d` and so on: at least 5 minutes from GitHub, 1 minute from your own `feedUrl`. Default `24h`. |
| `restart` | | When a release can't be loaded into the running server (a Node.js update, say): `"never"` (tell you; the default), `"now"`, or a time such as `"04:00"`. |

`sudo orivel update --latest` installs the newest release by hand at any time.
