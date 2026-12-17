# Running an Orivel server

Installing, updating and operating Orivel. Back to the [README](../README.md).

## Install as a service (systemd)

```sh
sudo ./deploy/install.sh                                   # HTTP on :9000
# or, with built-in HTTPS and automatic Let's Encrypt certificates:
sudo ORIVEL_DOMAIN=irc.example.com ORIVEL_EMAIL=you@example.com ./deploy/install.sh
```

The installer creates a `orivel` system user, installs the app to `/opt/orivel` and keeps data in `/var/lib/orivel`. It also adds a hardened `orivel.service` unit and a `orivel` admin command. Run it again to upgrade.

| Task | Command |
|---|---|
| Start / stop / restart | `sudo systemctl start\|stop\|restart orivel` |
| Reload config, users **and TLS certificates** without disconnecting anyone | `sudo systemctl reload orivel` or `sudo orivel reload` |
| Status (users, networks, certificate expiry) | `sudo orivel status` |
| Add a user | `sudo orivel add alice` |
| Change a password (signs them out everywhere; `--keep-sessions` to keep them signed in) | `sudo orivel passwd alice` |
| Delete a user (`--purge` also deletes their logs) | `sudo orivel del alice [--purge]` |
| Sign a user out of every browser (users can see their own sign-ins and sign devices out in Settings → Account & security → Signed-in devices) | `sudo orivel logout alice` |
| List users | `sudo orivel list` |
| Guests online now: count, nicks, addresses, how long, channels (`--count` for just the number) | `sudo orivel guests` |
| What a user's IRC connections negotiated (metadata, caps) | `sudo orivel net <user>` |
| Logs | `journalctl -u orivel -f` |

User commands talk to the running service over a private control socket (`/var/lib/orivel/orivel.sock`, mode 0600), so they take effect immediately: no restart, and no one is disconnected from IRC. If the service is stopped, the same commands edit the data directory directly.

For scripts, use `--password-stdin` or `ORIVEL_PASSWORD`, and `--yes` with `del`. To remove Orivel, run `sudo ./deploy/uninstall.sh`; add `--purge` to delete its data too.

## Updates without disconnecting anyone

The usual way to update is to run `git pull` in your checkout, then `sudo ./deploy/install.sh` again. The commands below are for other set-ups: installing from a folder or a zip you made yourself (for example with `zip -r orivel.zip Orivel -x 'Orivel/node_modules/*' 'Orivel/.git/*'`), or from a signed release feed you host.

Each release lives in its own folder (`/opt/orivel/releases/<version>`, with `/opt/orivel/current` pointing at the live one). An update loads the new code **into the running process**. Every IRC connection, TLS ones included, stays open, so nobody on IRC sees a quit or a join. Open browser tabs reconnect and reload by themselves (half-typed messages are kept).

| Task | Command |
|---|---|
| Install from a checkout folder or a release zip (hot when possible) | `sudo orivel update /path/to/orivel` or `sudo orivel update orivel-1.3.0.zip` |
| …or drop it in the inbox and it installs itself | `sudo cp orivel-1.3.0.zip /opt/orivel/inbox/` (or `scp` it there, see below) |
| Only check whether it can be hot-applied | `sudo orivel update orivel.zip --dry-run` |
| Go back to the previous release | `sudo orivel rollback` |
| Graceful restart (clean QUIT, reconnect in seconds, gaps filled from chathistory) | `sudo orivel restart` or `sudo orivel restart --at 04:00` |
| Check Node.js / OpenSSL / SQLite / packages for known CVEs | `orivel security` |
| Back up history, config, users and certificates (runs nightly too) | `sudo orivel backup` |

Every update is extracted, checked for links escaping the release, given its dependencies, and **self-tested in a separate unprivileged process** before the live service is touched. After the swap, Orivel checks itself: the same IRC sockets are still open, the web server answers, the database responds. If any check fails, it rolls back to the old code on its own.

A **restart is still needed** when the update is to Node.js itself (or the OpenSSL/SQLite built into it), or when a release says its live state changed shape (`HOT_ABI`). Then `orivel update` installs the release and does what `/etc/orivel/update.json` says: `"restart": "never"` (tell you; the default), `"now"` or `"04:00"`. A restart sends a clean QUIT, so give your networks fallback servers (network settings → *Fallback servers*). Orivel then reconnects to the next server within about two seconds when one goes down. That also covers rolling restarts of your ircds.

To `scp` releases straight into the inbox, give it a deploy group once (kept on upgrades):

```sh
sudo groupadd -f orivel-deploy && sudo usermod -aG orivel-deploy "$USER"
sudo chgrp orivel-deploy /opt/orivel/inbox && sudo chmod 2770 /opt/orivel/inbox
# log out and back in, then from anywhere:  scp orivel.zip you@server:/opt/orivel/inbox/
```

Uploads are only picked up once they've stopped growing. Anyone in that group can install code that runs as the Orivel service, so keep the group to people who could `sudo` anyway, or set `"requireSignature": true`. Dependencies are installed with `--ignore-scripts`, so nothing in a release runs as root.

`/etc/orivel/update.json` is root-owned, so the service itself can never change what it trusts. Signed releases (ed25519) are optional for the inbox and a zip given on the command line (`"requireSignature": true` makes them mandatory); `update --latest` needs one unless `"allowUnsigned": true`. They are always required for the optional release feed (`"feedUrl"`):

```sh
orivel release-key ~/orivel-release.key          # once, on your own machine: prints the public key for update.json
orivel sign orivel-1.3.0.zip --key ~/orivel-release.key   # writes orivel-1.3.0.zip.sig next to it
```

### New releases: a notice, or automatic updates

Once a day, a root-run timer asks GitHub for the latest Orivel release. When there's a newer one it says so in the journal, in `orivel status`, and in the web app for the accounts listed in `config.json` → `"admins": ["yourname"]` (a banner, and Settings → Help & about). Nobody else is told which version you run. It never installs anything unless you turn on automatic updates:

| Task | Command |
|---|---|
| Install the newest release now | `sudo orivel update --latest` |
| Check now | `sudo orivel update --check` |
| Automatic updates on, checking every 6 hours | `sudo orivel auto-update on 6h` |
| Automatic updates off (the notice stays) | `sudo orivel auto-update off` |
| No checks at all | `sudo orivel update-check off` |
| What's set, and what the last check found | `orivel auto-update` |

The interval takes minutes, hours or days (`1m`, `30m`, `6h`, `1d`). From GitHub the shortest is 5 minutes, because GitHub allows 60 unauthenticated requests an hour per address; with your own signed feed (`"feedUrl"`) it can be every minute. If GitHub says the limit is reached, the check waits until GitHub's reset time. The commands write `"updateCheck"`, `"autoUpdate"` and `"checkEvery"` in `/etc/orivel/update.json` and set the timer to match. If you edit the file by hand, run `sudo orivel auto-update on` or `off` afterwards so the timer follows.

Automatic updates install **signed releases only**: the signature must match the Orivel release key built into your current version (or a key in `"publicKeys"`), so someone who got into the GitHub repository still couldn't push code onto your server. An unsigned release is reported, not installed, and `sudo orivel update --latest` refuses it too: it also needs a signature from a trusted key. Set `"allowUnsigned": true` to let `--latest` install an unsigned release after checking its published SHA-256 (that file comes from the same GitHub release, so it only catches a damaged download). Each update is staged, self-tested and hot-loaded as above, so it doesn't disconnect anyone, and it rolls back if its checks fail. To follow a fork's releases, set `"releaseRepo": "owner/name"` and its signing key in `"publicKeys"`. If you have your own signed feed (`"feedUrl"`), it's used instead of GitHub.

Releases from 1.5.35 on are signed. A server on 1.5.34 doesn't know the key yet, so install 1.5.35 or later by hand once (download the zip and `sudo orivel update orivel-X.Y.Z.zip`, or set `"allowUnsigned": true` for one `sudo orivel update --latest`); automatic updates work from then on. Installs set up before this version need `sudo ./deploy/install.sh` once more for the commands to run as root and for the timer to follow the interval; until then the check runs once a day.

The running service also checks Node.js and its dependencies against nodejs.org's security releases and the npm advisory database once a day. It logs anything it finds to the journal and shows it in `orivel status`. Set `"securityCheck": false` (no network calls) or `"offline"` (built-in table only) in `config.json`.

## Guest web chat

Orivel can also serve a no-account web chat on a second port, alongside the account login. Visitors pick a nickname (and optionally their NickServ password) and land in your channels. When they leave, nothing is kept: history lives in memory only, and there are no text logs, uploads (unless allowed) or push notifications. Guests can't add or change networks.

```json
"defaultNetwork": { "name": "Example Chat", "host": "irc1.example.net", "port": 6697, "tls": true, "servers": ["irc2.example.net"] },
"guest": { "enabled": true, "port": 5001, "channels": ["#chat"], "maxPerIp": 3, "uploads": false },
"webirc": { "irc1.example.net": "a-long-random-secret" }
```

Then run `sudo systemctl reload orivel`. If HTTPS is on, the guest port uses the same certificate and renewals. **Set up WEBIRC.** Without it, every guest appears to the IRC server as Orivel's own IP, so one ban would hit them all. Add the matching block to unrealircd.conf on each server, using Orivel's IP:

```
webirc { mask 198.51.100.7; password "a-long-random-secret"; };
```

**Running Orivel on one of the IRC servers itself** (next to the IRCd): point `defaultNetwork` at that server's own address, so guests always arrive where its `webirc` block applies, and keep the certificate check with `tlsServername`. For example: `"host": "198.51.100.7", "tlsServername": "irc.example.net"`. With a round-robin name, the other servers would each need a `webirc` block for this address too.

The nickname box is pre-filled with a suggestion from `defaultNick` (each `#` becomes a random digit, e.g. `"ExampleChat#####"` gives `ExampleChat48213`; default `Guest#####`). Guests can change it, and a returning guest gets the nickname they used last time.

Guests are limited per connection: `maxPerIp` at once and `perIpPerHour` new sessions. IPv6 is counted per /64, because one home gets a whole /64, and also per /48 (`maxPerSite`, 10 at once; `perSitePerHour`, 60), because one person can easily hold a whole /48. `maxTotal` caps the number overall. Before joining, the browser has to solve a small proof-of-work puzzle (`powBits`, 16 by default with HTTPS). That takes under a second for a person but makes mass sign-ups expensive, and it gets 4× harder when the chat is half full and 16× harder at 80%. The puzzles are signed rather than stored, so asking for them costs the server nothing.

Each guest can have `maxConversations` channels and DMs open (30) in up to `maxTabs` browser tabs (5), and gets 5 reconnects per 10 minutes. Channel lists, WHOIS lookups and history requests are rate-limited too. Guests always leave with the configured `quitMessage` and `partMessage`, even through `/raw`. Link previews and the media proxy fetch URLs from Orivel's own address, so guests don't get them unless you set `"linkPreviews": true`. A guest who logs in to a registered nickname (its password when joining, or `/msg NickServ IDENTIFY`) can upload an avatar even with uploads off. It's kept for that account and published again whenever they log in to it (`"avatars": false` turns this off). Avatars still work for them, at up to 120 images a minute. Each guest's scrollback is capped (`keepPerConversation`, 300) and kept in memory only. Sessions end after `maxHours` (12; `0` for no limit, so a session lasts as long as a tab is open), and the guest can simply join again. `orivel status` shows how many guests are online and how much memory their history uses. For a **public-only server**, set `"accounts": false`: the main port becomes the guest chat and account logins are refused. A guest who closes the tab is quit (`"quitMessage"`) after `graceSeconds`, 120 by default, so a page reload doesn't drop them. Account users keep their own connections and don't send WEBIRC, unless `"webircAccounts": true`.

## Notifications when Orivel isn't open

Settings → Notifications → *Notify this device when Orivel isn't open* subscribes the browser to Web Push. Highlights and direct messages are then pushed only while no Orivel tab is on screen, at most one per conversation every 15 seconds. Payloads are end-to-end encrypted to the device (RFC 8291), so the push service (Google, Mozilla, Apple) can't read them. This needs HTTPS. On iPhone/iPad it only works after *Add to Home Screen*.

## Thumbnails (optional)

With `"thumbnails": true` in `config.json`, image previews are sent as small WebP thumbnails, roughly 40 KB instead of multi-megabyte photos, which is much better on mobile data. The full image still opens on click. This uses the optional `sharp` package. **Trade-off:** untrusted images are then decoded on the server (libvips) instead of in the browser's sandbox, which is why it's off by default. `orivel security` covers sharp too.

## Docker

```sh
docker build -t orivel .
docker run -d -p 9000:9000 -v orivel-data:/data --name orivel orivel
docker exec -it orivel node bin/orivel.js add yourname
```
