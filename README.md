# Orivel

**A modern, self-hosted IRC web client.** Orivel runs on your own server, stays connected to IRC while you're away, and gives you a fast web app (installable on phones and desktops) with the newer IRCv3 features: avatars and profiles, reactions, replies, typing indicators, read markers synced across devices, server-side history, multi-line messages and message deletion.

![Orivel with the Midnight theme](docs/screenshot-midnight.png)

## What you get

- **Always connected.** Your IRC connections live on the server. Close the tab, open it on your phone: everything is there, with search over your whole history.
- **Modern IRC.** Avatars, reactions, replies, typing, read markers, multi-line messages, deletion and edits, chat history, SASL (including SCRAM-SHA-256), STS, MONITOR and more. Full list: [Features](docs/features.md).
- **Friends lists** both people agree to, showing who's around, with a brief pop-up when one comes online. **Only on networks whose services support it**; elsewhere it stays hidden. See [Friends support for networks](docs/friends.md).
- **Notifications on any device**, even with the app closed (Web Push, end-to-end encrypted).
- **Themes:** 12 built in (including The Lounge's default look), plus an editor. Layouts: one conversation at a time, tiled panes or floating windows.
- **13 interface languages.**
- **A guest web chat** for your network's website, with proof-of-work, per-IP limits and WEBIRC.
- **Updates without disconnecting anyone:** new versions load into the running server; nobody sees a quit.
- **Private by design:** link previews and images are fetched by the server, never by your visitors' browsers. See [Security and privacy](docs/security-and-privacy.md).

## Try it in a minute

You need [Node.js](https://nodejs.org) 22.23.5 or newer (24.22.3+ and 26.13.1+ also work).

```sh
git clone https://github.com/Kelerion-UK/Orivel.git && cd Orivel
npm ci
npm run demo
```

Open http://localhost:9000 and sign in with **demo** / **demo**. The demo runs a pretend IRC network on your machine, with people chatting, avatars, history and reactions. Nothing leaves your computer.

## Install on a server

On a Linux server with systemd (Debian, Ubuntu and similar), as root:

```sh
git clone https://github.com/Kelerion-UK/Orivel.git && cd Orivel
sudo ./deploy/install.sh
```

That installs Orivel to `/opt/orivel`, keeps its data in `/var/lib/orivel`, runs it as its own `orivel` user, and listens on port 9000. Then add yourself and sign in:

```sh
sudo orivel add yourname
```

Open `http://your-server:9000`, sign in, and add your IRC network.

**With HTTPS** (recommended), point a domain at the server first and let Orivel get a free Let's Encrypt certificate:

```sh
sudo ORIVEL_DOMAIN=irc.example.com ORIVEL_EMAIL=you@example.com ./deploy/install.sh
```

Prefer containers? There's a `Dockerfile`; see [Running an Orivel server](docs/administration.md#docker).

## Everyday commands

| Task | Command |
|---|---|
| Add a user / change a password | `sudo orivel add alice` / `sudo orivel passwd alice` |
| See what's running (users, networks, certificate) | `sudo orivel status` |
| Apply `config.json` changes (nobody is disconnected) | `sudo systemctl reload orivel` |
| Logs | `journalctl -u orivel -f` |

More in [Running an Orivel server](docs/administration.md).

## Updating

In the folder you installed from, get the latest code and run the installer again:

```sh
cd Orivel
git pull
sudo ./deploy/install.sh
```

Or download `orivel-X.Y.Z.zip` from [Releases](https://github.com/Kelerion-UK/Orivel/releases) (check it with its `.sha256` file) and run `sudo orivel update orivel-X.Y.Z.zip`.

Your server also checks for new releases once a day and tells you (`orivel status`, and the web app for the accounts in `"admins"`); `sudo orivel update --latest` installs one, and `sudo orivel auto-update on 6h` installs signed releases by itself every 6 hours (any interval from 15 minutes). See [New releases](docs/administration.md#new-releases-a-notice-or-automatic-updates).

Either way, your settings, users and history are kept. The new version is tested in a separate process first, then loaded into the running server. IRC connections stay open, and open browser tabs reload by themselves. If anything looks wrong afterwards, Orivel rolls back on its own; `sudo orivel rollback` does it by hand. Other ways to update (a folder or zip with `sudo orivel update`, an update inbox, signed releases) are covered in [Running an Orivel server](docs/administration.md#updates-without-disconnecting-anyone).

## Settings

Orivel works out of the box. Server settings live in `/var/lib/orivel/config.json` (created on first run from [`defaults/config.json`](defaults/config.json)); after editing it, run `sudo systemctl reload orivel`. Common ones:

| Setting | What it does |
|---|---|
| `name` | Your installation's name, shown instead of "Orivel" everywhere people see it |
| `defaultNetwork`, `lockNetwork` | Pre-fill a network for new users, or allow only that one |
| `guest.enabled` | A no-account web chat for your network's website (see [guest web chat](docs/administration.md#guest-web-chat)) |
| `uploads.enabled` | Let users upload files and avatars |
| `history.maxAgeDays` | Delete messages older than this (0 keeps them) |

The everyday settings: [Configuration](docs/configuration.md). Everything else: [Advanced configuration](docs/advanced-configuration.md).

## Documentation

- [Features](docs/features.md): everything Orivel does, IRCv3 support, commands and shortcuts
- [Running an Orivel server](docs/administration.md): install, updates, guest chat, notifications, Docker
- [Configuration](docs/configuration.md): the everyday settings, HTTPS and updates
- [Advanced configuration](docs/advanced-configuration.md): reverse proxies, WEBIRC, calls, voice notes, guest limits and the rest
- [Friends support for networks](docs/friends.md): what a network's services need for friends lists
- [Security and privacy](docs/security-and-privacy.md): what Orivel protects, stores and sends
- [History, imports and text logs](docs/history-and-logs.md): bring history from other clients
- [Themes](docs/themes.md): the theme engine and editor
- [Development](docs/development.md): building, testing and how the code is organised

## Contributing

Issues and pull requests are welcome. Run `npm test` before sending changes; every change needs a test. [Development](docs/development.md) explains the layout, and [CLAUDE.md](CLAUDE.md) lists the rules that are easy to break.

## Credits and licence

Orivel is made by [Kelerion-UK](https://github.com/Kelerion-UK), written together with Claude (Anthropic).

Copyright © 2026 Kelerion-UK and contributors. Orivel is free software under the [GNU Affero General Public
License, version 3 or later](LICENSE): you can use, study, change and share it. If you share it, or run a modified
version as a service other people use, you must keep the copyright and licence notices and offer your users the
source code of your version under the same licence.

The emoji names come from the Unicode Consortium's emoji data ([licence](client/src/assets/emoji-names.LICENSE)).
