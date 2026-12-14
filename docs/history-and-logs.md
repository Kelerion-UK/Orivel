# History, imports and text logs

Back to the [README](../README.md).

## Importing history from another client

`orivel import-thelounge` imports history and networks from The Lounge: its text logs and SQLite store, merged and de-duplicated.

```sh
sudo systemctl stop orivel
sudo orivel add alice                                   # if you haven't already
sudo orivel import-thelounge /etc/thelounge/logs/alice --dry-run   # preview
sudo orivel import-thelounge /etc/thelounge/logs/alice
sudo systemctl start orivel
```

**What gets read.** The importer reads three things from the other client's home folder, which it works out from the logs path:

- the text logs, in `logs/alice/<network>-<id>/*.log`, including the older date-based layout
- the SQLite store, `logs/alice.sqlite3`
- your user config, `users/alice.json`

It runs as root to read those files, and writes Orivel's as the `orivel` user.

**How history is merged.**

- The same message appearing in both a text log and the SQLite store is imported once. The SQLite copy is preferred because it keeps the IRC message ID, and whether a message was yours or a highlight.
- Multi-line messages are put back together.
- Kicks, nick changes, modes, topics, joins, parts and quits are kept.
- Mentions of your nick become highlights, so they show up in the Mentions inbox.
- Imported history is marked as read.

**How networks are matched.**

- Each imported network is matched to an existing Orivel network by host, then by name. You can force a match with `--map "Libera.Chat=Libera"`.
- If there's no match, the network is created from your old settings: server, port, TLS, nick, SASL, channels, connect commands and ignores. It's set not to connect automatically unless you pass `--connect`.
- Channels you're still in show up as normal.
- DMs active in the last 90 days are opened. Use `--all-queries` for every DM, or `--recent-days N` to change the window.
- Channels you'd left are imported as searchable history. Add `--include-parted` to also list them in the sidebar, greyed out; they won't be rejoined.
- Networks you'd deleted in the old client always get their channels listed this way.

**Skipping big conversations.** Use `--list` to see every conversation and its size in seconds, without importing anything. Then pass `--skip` with a name or wildcard (repeatable), e.g. `--skip "#services" --skip "#oper-*"`, or `--skip "Network/#chan"` for one network only. Use `--only` to import just the conversations you name.

**Running alongside the old client.** The importer can run while the old client is still up: it reads in small chunks and waits whenever it's writing. For the fastest, cleanest import, stop it first (`sudo systemctl stop thelounge`).

**Re-running is safe.** Message IDs are deterministic, so running the import twice only adds what's new.

## Text logs

As well as its database, Orivel writes plain-text logs as messages arrive:

```
/var/lib/orivel/logs/<user>/<network>/#channel.log
/var/lib/orivel/logs/<user>/<network>/nick.log
/var/lib/orivel/logs/<user>/<network>/(server).log
```

- **One folder per network, for good.** The folder name is chosen from the network's name the first time something is logged, then saved with the network. Renaming the network doesn't create a new folder. To change it deliberately, edit "Text log folder" in the network's advanced settings, and the existing folder is moved.
- **One file per conversation.** A channel renamed with `draft/channel-rename` moves its log file instead of starting a new one.
- **Multi-line messages** are written with `| ` continuation lines.

Settings go in `config.json`: `"logs": { "text": true, "dir": "logs" }`. Set `"text": false` to turn text logs off. `systemctl reload orivel` reopens the log files, so logrotate works.

**Exporting.** `orivel export` writes logs from the database, including imported history:

```sh
sudo orivel export --out ~/irc-logs                    # everything, owned by you
sudo orivel export --network "Libera*" --only "#orivel" --since 2024-01-01 --format jsonl
sudo systemctl stop orivel && sudo orivel export --into-logs && sudo systemctl start orivel
```

`--into-logs` rebuilds Orivel's own text logs from the database, so they include everything you imported. It merges with what's already in each file, in time order, so lines Orivel wrote itself are never lost or doubled, and running it twice is harmless. Orivel then keeps appending new messages to the same files.

`orivel import-thelounge` does this automatically for the networks it imported (add `--no-logs` to skip it).

To fold an old log folder into a network's folder (e.g. one named after the server address by an older Orivel):

```
sudo systemctl stop orivel && sudo orivel merge-logs irc.example.net Example-Net && sudo systemctl start orivel
```

Conversations in both are combined in time order (each line once); the rest are moved. `--dry-run` shows what would happen.

## Download your data

Settings → Account → **Download your data** gives you a zip of everything your account has on this server, laid out to browse: `index.html` and `README.txt` at the top, then one folder per network with `Channels`, `Direct messages` and `Server messages`, each conversation a plain text file (one line per message, times in UTC). `Files/Your uploads` holds the files you uploaded, and `Files/From chats` the files hosted here that appear in your conversations (an image someone sent you, say) while this server still has them. Passwords, sign-in tokens, push subscriptions and network passwords are never included. Messages kept under your own history key can only be read while your account is unlocked. One export runs at a time per account; guests don't have it. Archives and files over 4 GB work too (ZIP64), though some old unzip tools can't open those.

### From The Lounge, without it running

`orivel export-thelounge <logs dir> --out file.zip` writes the same kind of zip for a The Lounge user, straight from The Lounge's own files, so it doesn't need to be running:

```
sudo orivel export-thelounge /etc/thelounge/logs/alice --out alice.zip
```

It reads the text logs and the SQLite log (a line in both appears once), and includes the uploaded files that the user's messages link to, taken from `<thelounge home>/uploads` (or `--uploads <dir>`). `--skip` and `--only` work as in `import-thelounge`, and `--tz +01:00` fixes the time of very old text logs. The zip is written with owner-only permissions (to you, if you used sudo).

