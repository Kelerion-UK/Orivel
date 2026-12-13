# Security and privacy

What Orivel protects, what it stores, and what it sends to whom. Back to the [README](../README.md).

## Security

- Passwords are hashed with scrypt.
- Sessions are HttpOnly SameSite cookies, and WebSocket upgrades are checked against the page's origin. A sign-in nobody has used for 90 days ends by itself (`signIn.maxIdleDays`; an open window counts as use).
- Login attempts are rate-limited.
- Uploads are served with `Content-Security-Policy: sandbox`, and only safe types are shown inline.
- Link previews and the image proxy refuse private and loopback addresses on every redirect hop.
- Network passwords, SASL secrets and client keys stay on the server and are never sent to the browser.
- Sign-in is limited per address (an IPv6 /64 counts as one address) and per account name: 30 wrong passwords in 15 minutes from anywhere blocks password sign-in to that account for the rest of the window, though browsers that are already signed in are not affected. An unknown name takes as long to refuse as a wrong password. Orivel prints a `[security]` warning at start-up for plain HTTP on a public address, guest chat without WEBIRC, and `trustProxy` without `trustedProxies`.
- What one Orivel user can change in another's history is limited. Deleting or editing a message for everyone works only for its author: the same logged-in account on both sides, or, where there are no accounts, the same nick and the same host. A nick alone never counts. Connections count as one network only when they use the same host name (see `sameNetwork` in [Advanced configuration](advanced-configuration.md#irc-connections)). Delete signals that arrive over IRC are ignored unless the network has Orivel signals turned on.
- The service can't write its own code: `/opt/orivel` is root-owned and read-only to it (systemd `ProtectSystem=strict`). Updates are installed by root, self-tested as the unprivileged user first, and trust settings live in root-owned `/etc/orivel/update.json`.
- Web Push endpoints must be public HTTPS, and Orivel connects to the address it checked, so a changed DNS answer can't redirect it.
- The web app's Content-Security-Policy allows scripts only from Orivel itself; IRC text is never inserted as HTML.
- Link-preview pages are parsed with linear-time searches, so a hostile page can't stall the server.

## Privacy: what other people and services can learn

| Who | What they can learn | Why, and how to change it |
|---|---|---|
| Websites linked in a chat | Your **Orivel server's** IP address and that the link was shown | Link previews are fetched by the server, never by your browser. Images, video and avatars go through Orivel too (`prefetch.proxyImages`), so remote sites never see your users' addresses. Turn previews off with `prefetch.enabled: false`. |
| Someone who DMs you a link | Nothing, unless you click "Show preview" | In a DM with someone you've never written to (and who isn't on your notify list), previews wait for a click. Otherwise a unique link would work as a read receipt. |
| Push services (Google, Mozilla, Apple) | When a notification is sent, and its size | Payloads are end-to-end encrypted (RFC 8291). Only devices you turn notifications on for are used. |
| Other IRC users | What any IRC client reveals: your nick, ident, real name, host (as your server shows it) and, if you allow it, typing notifications (Settings → Privacy) | CTCP replies: VERSION (configurable, `ctcpVersion`), PING, TIME and CLIENTINFO, at most 4 replies per 10 seconds. TIME is in UTC, except to an IRC operator: when the network shows the asker as an IRC operator (it checks with a WHOIS, which shows in the raw log), the answer is your window's local time and time zone. Guests always answer in UTC. |
| The IRC server, for guests | The guest's real IP address, via WEBIRC, if you configure it | That's what WEBIRC is for: bans and limits then apply to the real person, not to Orivel's address. |
| nodejs.org and the npm registry | That an Orivel server exists (a daily security check) | `"securityCheck": false` turns it off, `"offline"` uses the built-in table only. |
| api.github.com and github.com | That an Orivel server exists, when its root-run timer looks for a new release (once a day unless you change `checkEvery`), and downloads it if automatic updates are on | `sudo orivel update-check off` (`"updateCheck": false` in `/etc/orivel/update.json`). |

## What Orivel stores

| What | Where | How long |
|---|---|---|
| Messages of account users | `messages.sqlite` (and plain-text logs if `logs.text` is on, the default), unencrypted unless [`history.encrypt`](advanced-configuration.md#encrypted-message-history) is on | Forever by default. `history.maxAgeDays` prunes the database; text logs are yours to rotate. `orivel del <user> --purge` deletes a user's history and logs. |
| Guests' messages | Memory only | Until the guest leaves. Guests are never written to the database or text logs. |
| Guests' notify lists | A file per registered account | Kept for that account, only if the guest logged in to their registered nick. |
| Uploads | `uploads/` | Until the uploader deletes them (Settings → Account → Your uploads), or for `uploads.maxAgeDays` if set. Anyone with an upload's link can open it (links are random and unguessable). Guests' uploads can only expire. |
| The system log | journald | Guests joining and leaving, with nick and IP address, for abuse handling. Routine push activity (it names who you talk to) is only logged with `"debug": { "push": true }`. |
| Passwords | `users/*.json` | scrypt hashes. IRC network passwords and SASL secrets are stored as given (Orivel needs them to connect) and never sent to the browser. |
| In the browser | `localStorage` | The open conversation, settings, layout and theme, until you sign out. Signing out removes them and this browser's push subscription; device settings (such as text size) stay. |
