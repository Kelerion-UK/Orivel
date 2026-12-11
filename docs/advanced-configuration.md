# Advanced configuration

The settings few installations need. The everyday ones (listening, HTTPS, names, uploads, previews, the default network, updates) are in [Configuration](configuration.md). Back to the [README](../README.md).

Everything here goes in `config.json` unless it says otherwise, and a reload (`sudo systemctl reload orivel`) applies it.

## Behind a reverse proxy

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

Leave `trustProxy` off when nothing sits in front of Orivel: otherwise anyone could claim any address, and the per-address limits (sign-in attempts, guests) would mean nothing.

## IRC connections

| Key | Meaning |
|---|---|
| `webirc` | `{ "irc.example.net": "password" }`: pass each guest's real IP address to your own IRC server, so bans and connection limits hit that person rather than Orivel's address. `"*"` covers every server, fallbacks included. Your IRC server needs a matching WEBIRC block (see [Guest web chat](administration.md#guest-web-chat)). |
| `webircAccounts` | `true` sends WEBIRC for account users too (default off: they stay connected while away, so "their IP" is only wherever they last opened Orivel). |
| `defaultNetwork.servers` | Fallback servers for the default network, tried in turn when one is down. |
| `defaultNetwork.tlsServername` | Connect to `host` (for example an IRC server's own IP address) but check its TLS certificate as this name, such as the network's round-robin name. Only for the primary server, not the fallbacks. |
| `ctcpVersion` | The answer to CTCP VERSION. `{version}` is replaced with Orivel's version; `""` sends no answer. Guests use `guest.ctcpVersion` if it's set, otherwise this. |

## Link previews and media

| Key | Meaning |
|---|---|
| `prefetch.maxSizeMB` | Hard limit (default 50) for any image, video or audio Orivel will relay. Users choose their own lower limit in Settings → Chat & media. |
| `prefetch.allowPrivateAddresses` | Allow previews of LAN and loopback addresses (default `false`). Leave it off unless you trust every user: it lets them make Orivel fetch pages from your internal network. |
| `thumbnails` | `true` sends image previews as small WebP thumbnails (roughly 40 KB instead of multi-megabyte photos); the full image still opens on click. Needs the optional `sharp` package. See [Thumbnails](administration.md#thumbnails-optional). |
| `thumbnailCacheMB` | How much disk the thumbnail cache may use (default 300). |

## Voice notes and speech to text

**`voiceNotes`**: `true` adds a microphone button to the message box. A voice note (up to 5 minutes) is uploaded like any file and plays inline. Needs `uploads.enabled` (and `guest.uploads` for guests) and HTTPS. Default `false`.

**`speechToText`** turns voice notes into text instead (needs `voiceNotes`). Off unless `"enabled": true`, with:

| Key | Meaning |
|---|---|
| `whisper` | Path of [whisper.cpp](https://github.com/ggml-org/whisper.cpp)'s `whisper-cli`. |
| `model` | A ggml model file, such as `ggml-small.bin`. |
| `ffmpeg` | Default `ffmpeg` on the PATH. |
| `language` | `auto` or a code like `en` (a fixed language is faster). |
| `threads`, `maxSeconds`, `maxQueue`, `niceness` | 2 threads, 300 seconds, 4 notes waiting, niceness 10. |

Accounts only, never guests. Notes are processed one at a time at low priority, and the audio is deleted afterwards. Each user then picks "Send audio link" or "Speech to text" in Settings → Appearance. Rough cost: the `small` model needs about 0.8 GB of memory and a few seconds of CPU per 30 seconds of speech on two threads.

## Voice and video calls

Calls between two people using this Orivel server. Default off.

```json
"calls": {
  "enabled": true,
  "turn": { "urls": ["turn:turn.example.com:3478?transport=udp", "turn:turn.example.com:3478?transport=tcp"], "secret": "…" }
}
```

| Key | Meaning |
|---|---|
| `turn.secret` | The same `static-auth-secret` (at least 16 characters) as your TURN relay, such as [coturn](https://github.com/coturn/coturn) with `use-auth-secret`. Orivel hands each caller a short-lived credential made from it. |
| `turn.ttlSeconds` | How long that credential lasts (default 3600). |
| `relayOnly` | Default `true`: all call audio goes through the relay, so neither person sees the other's IP address. `false` allows direct connections. |
| `ringSeconds` | How long a call rings (default 45). |
| `video` | Default `false`. `true` adds video calls; the relay then carries both people's video, so allow for the bandwidth. |
| `videoKbps` | The most each person's video may use (default 600). Give coturn `max-bps` room for it, about 200000 bytes/s per call. |

Calls need HTTPS, work only between accounts on the same server and IRC network, need both people to be logged in to a registered nick (a services account), and aren't available to guests. Audio is encrypted end to end and goes browser to browser through the relay; Orivel only passes the set-up messages. Each person chooses who can ring them in Settings → Appearance, from the people they've allowed with **Allow to call me** in the right-click menu. Lock the relay down: deny private address ranges (`denied-peer-ip`), disable its CLI, and open only its listening and relay ports.

## Guest web chat

How guest chat works, and how to set up WEBIRC for it, is in [Guest web chat](administration.md#guest-web-chat). All its settings go under `"guest"`:

| Key | Default | Meaning |
|---|---|---|
| `enabled`, `port`, `host` | `false`, `5001`, as the main listener | Where guest chat listens. |
| `channels` | `["#chat"]` | Channels guests join. |
| `defaultNick` | `"Guest#####"` | Suggested nickname; each `#` becomes a random digit. |
| `nickPattern` | IRC nick characters, up to 30 | A regular expression every guest nickname must match, for a network with stricter rules. |
| `maxPerIp`, `perIpPerHour` | 3, 20 | Guests at once, and new guest sessions per hour, from one address (IPv6: one /64). |
| `maxPerSite`, `perSitePerHour` | 10, 60 | The same per IPv6 /48, since one person can easily hold a whole /48. |
| `maxTotal` | 200 | Guests at once in all. |
| `maxConversations`, `maxTabs` | 30, 5 | Channels and DMs one guest can have open, and browser tabs per guest. |
| `maxHours` | 12 | A guest session ends after this long (they can simply join again); `0` for no limit. |
| `graceSeconds` | 120 | Keep a guest's IRC connection this long after their last tab closes (reloads, flaky mobile connections). |
| `keepPerConversation` | 300 | Messages a guest can scroll back to, per channel or DM (memory only). |
| `powBits` | 16 with HTTPS, 0 without | Difficulty of the "slow down" check when joining (proof of work in the browser). |
| `uploads`, `linkPreviews`, `avatars` | `false`, `false`, `true` | Uploads; link previews and the media proxy; avatars for guests logged in to a registered nick. |
| `quitMessage`, `partMessage`, `ctcpVersion` | `"Web chat closed"`, `"Leaving"`, as `ctcpVersion` | What guests send. |

## Interface

| Key | Meaning |
|---|---|
| `layouts` | `true` (everyone) or `"registered"` (account users, and guests while logged in to their registered nick) offers Settings → Appearance → Windows: one conversation at a time (the default), **tiled** panes, or **floating** windows. Each device chooses its own; phones always show one at a time. |
| `appLabel` | The name under the icon when the web app is installed on a phone or desktop, if it should differ from `name`. Unlike `name`, it never reaches IRC. Installed apps pick up a change on the device's own schedule, or when reinstalled. |
| `theme.allowCustomCSS` | `false` ignores the custom CSS in themes (default `true`; it's always sanitised so it can't load anything from elsewhere). |
| `sourceUrl` | A link to your Orivel's source code, shown in Settings → Help & about. The licence (AGPL-3.0) requires it if you run a **modified** Orivel for other people; unset, no link is shown. |

## Notifications

| Key | Meaning |
|---|---|
| `push` | `false` turns off Web Push (notifications when Orivel isn't open) for everyone. |
| `push.allowPrivate` | Allow push endpoints on private addresses, for a push server on your own network (default off). |
| `debug.push` | `true` writes each push delivery and "conversation read" event to the system log, for troubleshooting. Off by default: those lines name the people you talk to and when you were active. Failures are always logged, without names. |

## Server housekeeping

| Key | Meaning |
|---|---|
| `securityCheck` | Daily check of Node.js and Orivel's dependencies for known security problems. `false` makes no network calls; `"offline"` uses the built-in table only. |
| `logs.dir` | Where text logs are written (default `logs` in the data directory). |
| `control` | `false` turns off the local control socket that the `orivel` command uses to reach the running service, so commands such as `orivel add` or `orivel reload` can't apply changes live. |

## Update policy (`/etc/orivel/update.json`)

The everyday keys (`updateCheck`, `autoUpdate`, `checkEvery`, `restart`) are in [Configuration](configuration.md#updates). The rest:

| Key | Meaning |
|---|---|
| `publicKeys` | Extra ed25519 public keys (from `orivel release-key`) trusted to sign releases, besides the official Orivel key. |
| `requireSignature` | `true` refuses unsigned releases from the command line and the update inbox too. |
| `releaseRepo` | Where to look for releases (default `Kelerion-UK/Orivel`). For a fork, also add its signing key to `publicKeys`: the official key only counts for the official repository. |
| `feedUrl` | Your own signed release feed (a JSON document `{ "version", "url", "sig" }`), used instead of GitHub. Always signature-checked. |
| `quitMessage` | Sent when an update needs a restart. |

How updates are installed, signed and rolled back is in [Updates without disconnecting anyone](administration.md#updates-without-disconnecting-anyone).
