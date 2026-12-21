# Friends support for networks

Orivel can show a friends list that both people agreed to. The list belongs to the IRC network: its services keep it, know who is around and decide who may see what. Orivel only shows it, so it works **only on networks whose services answer as described here**. Everywhere else nothing appears.

This page is for people who run a network or write services modules. Orivel doesn't come with such a module. A `/friends` command that some networks already have won't work with Orivel unless it also answers this way.

## How Orivel finds out

Once you're logged in to an account, Orivel sends `WHO Friends`. It goes on only if the reply shows a user called `Friends` that is

- an IRC operator or network service (`*` in the WHO flags), and
- described (real name) by text that starts with `Friends lists`.

On any other network that one line is all that's ever sent (repeated twice in the next quarter of an hour, in case services were restarting). Reserve the nick `Friends` so that nobody else can use it.

## The list

Orivel then sends `FRIENDS APP`. `FRIENDS` is a command that the IRC server passes on to the service, like `/ns` (on UnrealIRCd, an `alias` block). The service answers with notices from `Friends`:

```
APP 1 BEGIN message off 100
APP 1 FRIENDS bob/on carol/away/Carol_ dan/off
APP 1 IN eve/1797870000
APP 1 OUT fred/1797870000
APP 1 BLOCKED gus
APP 1 END
```

| Line | Meaning |
|---|---|
| `BEGIN alerts hiding max` | How they hear that a friend is online (`message`, `notice` or `off`), whether they look offline to friends (`on` or `off`), and the most friends allowed |
| `FRIENDS` | `account/state`, where state is `on`, `away` or `off`; then `/nick` if they're using another nick |
| `IN`, `OUT` | Requests received and sent: `nick/time` (Unix time) |
| `BLOCKED` | Accounts they blocked |
| `END` | The list is complete |

Leave out lines with nothing in them, and repeat a line if it would get too long. Send the whole list again, from `BEGIN` to `END`, whenever it changes, until that connection closes.

- `APP 1 LOGIN` instead of a list: they aren't logged in.
- `APP 1 CLOSED`: the feature isn't open to them.

Orivel asks again every five minutes, in case services restarted.

## Changes

`FRIENDS APP <change> <value>`, where the change is `ADD`, `ACCEPT`, `DECLINE`, `CANCEL`, `REMOVE`, `BLOCK` or `UNBLOCK` with a nick, `ALERTS` with `message`, `notice` or `off`, or `HIDE` with `on` or `off`. Answer with a line to show the person, then `DONE`, then the new list if it changed:

```
APP 1 RE Request sent to bob. You'll be friends if they accept.
APP 1 DONE
```

## Keep in mind

- Show someone's presence only after they accepted, and stop as soon as either side ends it.
- Don't let the answers reveal that someone declined, blocked or removed the other person, or is hiding.
- Limit how many requests one account can send.
