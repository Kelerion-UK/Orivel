# Features

Everything Orivel does, in detail. Back to the [README](../README.md).

## Highlights

- **Avatars everywhere.**
  - You can set your own avatar, display name, pronouns, status, website and name colour with [IRCv3 metadata](https://ircv3.net/specs/extensions/metadata) (`draft/metadata-2`, or UnrealIRCd's `draft/metadata`). Who sees it depends on their app and the server: many apps don't support metadata, and many servers only share it with people in a channel with you. Paste a URL, or upload an image; Orivel crops and resizes it for you.
  - Orivel shows other users' metadata avatars, and channel avatars too.
  - Some IRC servers (UnrealIRCd, for one) only share avatars between people in a channel together. Orivel users on the same Orivel server still see each other's avatar and display name in DMs.
  - **IRCCloud users' public avatars** appear automatically. Orivel maps their `uid…`/`sid…` ident to `static.irccloud-cdn.com/avatar-redirect/<id>`.
  - Anyone without an avatar gets a generated gradient avatar.
- **Reactions, replies, typing, deletion:** `+draft/react`, `+draft/unreact`, `+reply` (sent with `+draft/reply` too, for older clients), `+typing` and `draft/message-redaction`.
- **History that just works.**
  - `chathistory` gives you infinite scroll back through server history, and catch-up after a reconnect.
  - `CHATHISTORY TARGETS` finds DMs that arrived while you were away.
  - Everything is also stored locally in SQLite, with full-text search.
- **Read markers synced across devices** (`draft/read-marker`), plus a "New messages" divider.
- **Multi-line messages** (`draft/multiline`), with automatic splitting by byte length when the server doesn't support it.
- **Themes.** There are 12 built-in themes, including **The Lounge** (its default look: blue-grey sidebar, white chat; best with Classic IRC messages), and a live **theme editor**:
  - a colour picker with opacity for every surface
  - a one-click palette generator from a single hue
  - 14 bundled fonts (Inter, Atkinson Hyperlegible, OpenDyslexic, JetBrains Mono and more), or any font on your device; corner radius and text size
  - a separate colour for `/me` lines, if you want one
  - separate sidebar colours, for a dark sidebar beside a light chat
  - nick-colour tuning
  - gradient or image wallpapers with glass blur
  - custom CSS (sanitised)
  - WCAG contrast warnings
  - import/export as JSON

  Themes are saved to your account and follow you to every device. You can also have the theme follow your system's light/dark setting.
- **Three message layouts:** Modern (grouped, with avatars), Bubbles (chat-app style) and Classic IRC (one line per message).
- **Quality of life:**
  - <kbd>Ctrl</kbd>+<kbd>K</kbd> quick switcher, and full-text search with `from:nick`
  - mentions inbox
  - tab-completion for nicks, `#channels`, `/commands` and `:emoji:`
  - word suggestions while you type, like T9/predictive text on a phone: no AI, just counting. A built-in dictionary ranked by how common each word is, plus the words people actually use in your chats (and how they capitalise them), plus which word usually comes next. Shown as 3 words above the box (Tab takes the first; → steps through them and Enter takes the chosen one) or greyed out inline (Tab or → takes it), in Settings → Chat & media. It's set per device, not synced: on by default on phones and tablets, off on desktops. Worked out in the browser from history it already has: nothing is sent or stored. Dictionary: [SCOWL](http://wordlist.aspell.net) by Kevin Atkinson (see `client/src/assets/words-en.LICENSE`); rebuild it with `node scripts/build-wordlist.js`
  - "Did you mean …?" before sending a likely typo: commands (`/jion` → `/join`), services commands (`/ns idnetify` → `/ns IDENTIFY`), the IRCd's own oper commands, and nicks and channels from the current window (`Opsrey: hi` → `Osprey: hi`). Tab uses the suggestion, Enter sends what you typed, and nothing is ever changed without asking (Settings → Chat & media)
  - on a phone, an @ button beside the message box opens the list of people in the channel, as there's no Tab key; the nick you tap replaces the @. Typing @ does the same, so the button can be switched off (Settings → Chat & media)
  - The phone keyboard's own capital letters and autocorrect in the message box can be switched off, so a message can start with a lowercase nick and words aren't changed as you type (Settings → Chat & media)
  - an emoji picker
  - IRC operators: IP addresses in notices and messages link to ipinfo.io (or AbuseIPDB, Shodan, or any site — per network, in Network settings)
  - clicking a #channel in a message asks before joining (channels you're already in just open)
  - copying messages gives log-style lines with their time: `[13:27] <nick> text` (selecting part of one message copies just that text)
  - on a phone, pressing and holding a message opens its menu; **Select text** there opens the message where you can press and drag to select part of it, then copy
  - ↑/↓ typing history per window (what you typed in that channel or DM), kept on the server like .bash_history so it follows you between devices (`users/<name>.history`, last 3000 lines in all; lines with passwords are never saved)
  - Download button on images (in chat and full size); optionally save straight into a folder you choose (Chrome/Edge/Brave/Opera on HTTPS)
  - highlight rules: words or phrases matched as whole words, anywhere, or by regex; case-sensitive or not; limited to a network or channels; each in its own colour if you like; "never highlight from" bots and services; and a "Try it" box (Settings → Notifications)
  - /whois shown as a card: real name, account, channels, server, connected/idle times in days, hours, minutes, seconds — plus everything IRC operators see (real host/IP, modes, certificate, country, ASN, secret channels)
  - every command shows a result: replies Orivel normally keeps to itself (WHO, NAMES, modes, ban lists…) are shown when you asked for them, "done (no reply)" when the server only acknowledges — in the window you typed it in (commands that get no answer at all, like many custom or services commands, stay quiet)
  - the conversation that made the notification sound pulses in the sidebar until you look at it (never when muted), with a missed-message count badge on the right
  - drag files onto the chat to send them straight away, or onto the message box to add a message first (paste works too)
  - delete a message just for yourself (“Delete for me”, on all your devices; it stays deleted even if the server replays history), or for everyone: through the IRC server's own message-redaction when it has it, otherwise for everyone on the same Orivel server (applied directly inside Orivel — nothing is sent over IRC). Only the message's author (or, for deletes, a channel operator) can do this. Optionally, per network, also to Orivel users on other installations over IRC (turned off by default; delete signals received over IRC are ignored unless it's on: an invisible tag where the server delivers it, else a small `CTCP ORIVEL DELETE`)
  - **Clear history:** right-click a conversation (its messages, header or sidebar entry; on a phone, press and hold the header) to delete your stored copy of it, on all your devices. It stays cleared even if the IRC server replays history. Other people keep their copies, and text log files, if the server writes them, aren't changed
  - drag networks, channels and DMs in the sidebar to rearrange them (or right-click → Move up / Move down); the order is saved to your account, and channels are joined in that order
  - link previews: images, video and audio (with seeking), file cards, click-to-play YouTube/Vimeo, and a lightbox
  - each user picks the largest file that loads automatically (bigger ones get a “Show image · 23 MB” button) and the preview size (small/medium/large)
  - drag-and-drop or paste to upload; Settings → Account lists your uploads, to delete any of them
  - mIRC formatting rendered, plus <kbd>Ctrl</kbd>+<kbd>B</kbd>/<kbd>I</kbd>/<kbd>U</kbd> shortcuts, and a colour button by the message box (works on phones): text and background colours, bold, italic, underline and Plain, for the selected text or for what you type next, with a preview of how the message will look
  - joins and parts condensed into one line
  - pin and mute conversations; set a channel to notify for every message rather than just mentions
  - sign-in security (Settings → Account & security): change your password, two-factor codes from an authenticator app with recovery codes, and passkeys (fingerprint, face or device PIN; needs HTTPS on a host name). Locked out? The admin runs `orivel 2fa-off <user>`
  - message requests (off by default, Settings → Privacy): a first DM from someone new waits in its own list with no notification or previews until you accept, delete or ignore it. Replying accepts. People on your notify or call list, services, and anyone you've written to before are never held
  - `inline code` and ```code blocks``` are shown as code
  - pasting a long block of text offers to upload it as a text file and send the link instead
  - lines you send in a quick row are spaced out after the first 5 (one every 2 seconds, like irssi), so a paste doesn't get you disconnected for flooding or kicked by a channel's flood protection; the window says how many are still waiting
  - unsent text follows you between devices (never lines that carry passwords)
  - irc:// and ircs:// links open in the app: it asks before joining a channel, or fills in a network form for you to save
  - save a message to find it again (its ⋯ menu), list the links and files shared in a conversation, and jump to a date (all in the Search window; the last two also on a conversation's right-click menu)
  - channel settings (right-click a channel): topic, common modes, key and limit, and the ban, exception and invite lists with add and remove. Anyone can look; the server enforces who may change
  - every conversation has a ⋯ button (pin, mute, notifications, channel settings, links, jump to date, ignore, clear history); Settings has a search box, and a Privacy tab with the ignore list, hidden lines and message requests
  - quiet hours: no sounds, pop-ups or pushes between two times of day (Settings → Notifications)
  - if your nick is in use when you connect, it's taken back as soon as it's free (per network, on by default); optional rejoin after a kick (off by default; gives up on the third kick in ten minutes)
  - the image popup shows who posted the picture and its link, and steps through every image in the conversation with ←/→
  - CTCP answers (VERSION, PING with its round trip…) appear in the window you asked from
  - desktop notifications with sound
  - auto-away when you close the browser
  - a channel browser
  - role-aware right-click menus for regular users, channel ops and IRC operators (see below)
  - a per-network **capabilities, ISUPPORT and raw IRC log** inspector, for IRC operators (no ISUPPORT tab in guest chat)
  - an installable PWA, and a mobile layout; on a phone the ☰ button turns red with a dot when a DM or mention waits in another conversation, and the theme's accent colour for other new channel messages (muted conversations and message requests don't count)
- **Encrypted history** (off unless the server's admin turns it on, with trade-offs): stored messages encrypted with a server key, or with a key only each user can open ([details](advanced-configuration.md#encrypted-message-history))
- **Voice** (each is off until the server's admin turns it on; see [Advanced configuration](advanced-configuration.md#voice-notes-and-speech-to-text)):
  - voice notes: tap the microphone, speak (up to 5 minutes), tap again to send; it plays inline
  - speech to text: send what you said as text instead, transcribed on your own server (Settings → Appearance)
  - voice and video calls between two people on the same Orivel server, encrypted end to end; only people you've allowed (right-click → **Allow to call me**) can ring you

| Theme editor | Profile card (IRCv3 metadata) |
|---|---|
| ![](screenshot-theme-editor.png) | ![](screenshot-profile-card.png) |
| **Terminal theme + Classic layout** | **Sakura theme + Bubbles layout** |
| ![](screenshot-terminal-classic.png) | ![](screenshot-sakura-bubbles.png) |

## IRCv3 support

| Area | Specs |
|---|---|
| Foundation | CAP 302, `cap-notify`, `message-tags`, `batch`, `server-time`, `labeled-response`, `echo-message`, standard replies (`FAIL`/`WARN`/`NOTE`) |
| Auth & security | `sasl` with **SCRAM-SHA-256**, SCRAM-SHA-1, PLAIN and EXTERNAL (CertFP); `sts` policies (persisted); WEBIRC for operators |
| Profiles | `draft/metadata-2` and `draft/metadata-3` (before-connect, SUB, SYNC, 774 retry), UnrealIRCd's `draft/metadata` + `draft/metadata-notify-2` (with SUB), and legacy `draft/metadata-notify-2`; IRCCloud public avatars |
| Messaging | `+reply` · `+draft/reply`, `+draft/react`/`+draft/unreact`, `+typing`, `draft/multiline`, `draft/message-redaction`, `CLIENTTAGDENY` respected, `STATUSMSG`, CTCP |
| History & sync | `chathistory` / `draft/chathistory` (LATEST, BEFORE, TARGETS), `draft/event-playback`, `draft/read-marker` |
| Presence & state | `account-notify`, `account-tag`, `away-notify`, `extended-join`, `chghost`, `setname`, `invite-notify`, `multi-prefix`, `userhost-in-names`, `MONITOR` + `extended-monitor`, WHOX, `BOT` mode, `draft/no-implicit-names` |
| Channels & accounts | `draft/channel-rename`, `draft/account-registration` (`/register`, `/verify`), `draft/extended-isupport` |

IRC operators can open **Capabilities & raw log** from a network's menu to see exactly what each server negotiated. It's hidden from everyone else, and the raw log is only sent while you're opered.

## Languages

Settings → Appearance → Language: English (UK), English (US), Español, 简体中文, العربية (right to left), Português (Brasil), Bahasa Indonesia, Français, 日本語, Русский and Deutsch, or Automatic (the browser's language). Messages from IRC, and Orivel's own server messages, stay as they are.

Translations live in `client/src/locales/<code>.json` as `{ "English text": "translation" }`. Anything missing falls back to English. To add a language, add it to `LANGUAGES` in `client/src/lib/i18n.js` and add its file. `node scripts/i18n-check.js` shows how complete each language is, and `--missing <code>` lists what's left. In code, wrap text in `t("…")` (`$t` in templates), with `{name}` placeholders and `tn(n, one, other)` for plurals.

## Right-click menus (Regular / Channel operator / IRC operator)

Right-click or long-press any nick, avatar or member to get a context menu of actions. Under **Settings → Right-click menus** you choose which kinds of actions are useful to you:

| Profile | Shows |
|---|---|
| **Automatic** (default) | Everyday actions. Channel-operator tools appear only where you have +o/+h, and IRC-operator tools only once you're opered (detected from 381 / user mode +o). |
| **Regular user** | Only the everyday actions: profile, message, mention, WHOIS, copy, invite, notify when online, CTCP, ignore |
| **Channel operator** | Everyday actions plus op, half-op and voice, kick, quiet, ban (by host or account), kick + ban, unban, +I |
| **IRC operator** | All of the above plus kill, K-line, G-line, Z-line/D-line, shun, force join/part, force nick change, chghost and remote WHOIS |
| **Hand-picked** | Exactly the items you tick |

Each item can be switched on or off individually. Orivel also adapts to the server:

- **Bans and quiets follow `ISUPPORT`.** Quiet uses `+q` on Libera/Solanum, `~q:` on UnrealIRCd and `m:` on InspIRCd. Account bans use `~a:` or `$a:`.
- **Oper commands use the right syntax for each IRCd**: UnrealIRCd, InspIRCd, Solanum/Charybdis or Ergo. The IRCd is detected from the server's version string, and you can override it.
- **Prompts before sending.** Actions that need a reason or duration open a small dialog first, showing the exact command lines that will be sent.

You can also add your **own actions** as command templates. For example, `/msg ChanServ AKICK {channel} ADD {banmask} {reason}` or `/msg OperServ AKILL ADD +{duration} *@{host} {reason}`, placed in whichever section you like. `{nick} {user} {host} {account} {hostmask} {banmask} {accountban} {channel} {me}` are filled in automatically. Anything else, like `{reason}`, is asked for. Put one command per line to send several.

## Commands

The usual ones all work: `/join /part /msg /query /me /notice /nick /topic /kick /ban /op /voice /mode /invite /whois /away /back /list /ignore /raw`. A nick you change to with `/nick` is kept as the network's nickname, so you still have it after a reconnect. A rename by services or the server isn't kept.

**Notify list** (like mIRC's): `/notify <nick>` adds someone, `/notify -r <nick>` removes them and `/notify` lists who's online. You can also right-click someone → Add to notify list, or manage it in the **Notify list** window (the network's right-click menu, or **Edit…** on the sidebar section): add any nick, remove people, open a DM. The list is kept per network and watched with MONITOR. It shows in the sidebar with who's online, and you get a notification when someone on it comes online. Going offline is noted in the server window. Guests get it once they're logged in to a registered nickname: the server keeps their list for that account (up to 100 nicks), like their avatar.

**Friends** (only on networks that offer it): a list both people agree to, kept by the network's services rather than by Orivel. Ask someone with right-click → **Ask to be friends**, or `/friends add <nick>`; once they accept, you each see when the other is online, away or offline. The sidebar section appears when you have a friend or a request to answer, and its **Manage…** window covers requests, removing, blocking, how you're told, and looking offline to your friends. You both need a registered nickname and to be logged in. **On a network without friends support nothing appears**: a `/friends` command that works some other way isn't enough. What a network needs: [Friends support for networks](friends.md).

Orivel also adds:

| Command | What it does |
|---|---|
| `/avatar <url\|clear>` | Set your avatar |
| `/displayname <name>` | Set your display name |
| `/meta <key> [value]` | Set any metadata key on yourself |
| `/chanmeta <key> [value]` | Set channel metadata, e.g. a channel avatar |
| `/setname <realname>` | Change your real name |
| `/monitor + nick` | Get notified when someone comes online |
| `/register <email\|*> <password>` | Register an account |
| `/verify <account> <code>` | Verify a registration |
| `/cycle` | Part and rejoin the channel |
| `/close` | Close the current conversation |
| `/clear` | Clear the visible messages (they come back on reload; right-click → Clear history deletes them) |

Unknown commands are sent to the server as-is.

## Keyboard shortcuts

<kbd>Ctrl/⌘ K</kbd> quick switcher · <kbd>Ctrl/⌘ Shift F</kbd> search · <kbd>Alt ↑/↓</kbd> previous/next conversation · <kbd>Alt Shift ↑/↓</kbd> previous/next unread · <kbd>Alt 1–9</kbd> jump · <kbd>Tab</kbd> complete · <kbd>↑</kbd> recall · <kbd>Esc</kbd> cancel reply
