# Orivel: notes for Claude

Orivel is a self-hosted IRCv3 web client. It's one Node process that keeps users' IRC connections
open, stores history, and serves a Vue web app.
This file is public, so nothing about any real deployment goes here. Deployment details for this
checkout live in `CLAUDE.local.md` (git-ignored), if it exists.

**If `HANDOVER.md` exists, read it before doing anything, and update it in the same commit as every
release or server change.** It holds the current state, the servers, the owner's rules and the open
items, so that another session or another AI can carry on. (It's private: delete it, and `ops/`,
before the repository is made public.)

## Working on it

- Node 22.23.5+, 24.22.3+ or 26.13.1+ (see `engines`). ESM throughout. Uses `node:sqlite`.
  Runtime dependencies are deliberately few (`ws`, `acme-client` for HTTPS certificates, optional
  `sharp`), so don't add one without a strong reason.
- `npm ci` to install, `npm test` to run everything (node:test, about 100 tests, around a minute), and
  `npm run build` for the web client (Vite, writes `client/dist/`). Run `npm run demo` for a local demo
  with a mock IRC server.
- Every change gets a test. IRC behaviour is tested against `test/mock-ircd.js`, which can relay,
  echo with msgids and fake CASEMAPPING/PREFIX, rather than with mocks of Orivel's own classes.
- Run the full suite before every release. A release is: bump `version` in package.json, run
  `npm run build`, run `npm test`, and add a short entry to the README where behaviour changed.

## Layout

- `server/index.js`: HTTP/WebSocket server (`OrivelServer`), the account and guest listeners,
  `/api/*`, config reload, push, uploads, the security watch.
- `server/session.js`: one user's state (`UserSession`), the settings, and the WebSocket message
  handlers. `server/guest.js` holds guest (public, no-account) sessions: in-memory history, per-IP
  limits and proof-of-work.
- `server/network.js`: one IRC network per user (buffers, members, WHOIS collection, highlights,
  ignores). `server/irc/connection.js` covers sockets, CAP/SASL/WEBIRC, batches, labeled-response,
  reconnect/back-off and fallback servers. `server/irc/parser.js` parses and serialises lines.
- `server/friends.js`, `client/src/lib/friends.js`: friends lists kept by a network's services (`docs/friends.md`), built
  as an add-on (`server/addons.js`, `client/src/lib/addons.js`). It must stay harmless on networks without them.
- `server/commands.js`: `/commands`. `server/highlight.js`: highlight rules, shared with the
  browser, so it must stay free of Node APIs.
- Hot updates: `server/hot.js` (adopt the new code in-process, self-check, roll back),
  `server/abi.js` (`HOT_ABI`) and `server/updater.js` (stage/activate/inbox/feed/rollback).
  `server/control.js` is the local control socket that the `orivel` CLI (`server/cli.js`) talks to.
- `server/security.js`: the Node/dependency advisory check. `server/util.js` has SSRF-safe fetch
  and a linear glob matcher.
- `client/src/`: Vue 3. `store.js` holds the state and the socket. `components/` is the UI.
  `lib/actions.js` holds the right-click menu actions and IRCd-specific operator templates.
- `deploy/`: `install.sh`, the systemd units, and the `orivel` CLI wrapper.

## Rules that are easy to break

- **Release zips must contain a single top-level `orivel/` folder.** Without it the updater used to
  make the 0700 extraction folder the release root, the service user couldn't read it, and every
  update failed silently. The updater now chmods to 755, but keep the layout anyway:
  `mkdir pkg && cp -a orivel pkg/ && (cd pkg && zip -qr ../orivel-X.Y.Z.zip orivel -x 'orivel/node_modules/*' 'orivel/client/node_modules/*' 'orivel/.git/*')`.
- **Hot updates swap prototypes on live objects.** New fields need defaults in the `hotUpgrade()`
  and `hotAttach()` hooks, because old objects won't have run the new constructor. Changing object
  shapes incompatibly means bumping `HOT_ABI` (and `ADOPTS_FROM`). `test/hot.test.js` covers this.
  When in doubt, load the previous release zip into a running server and hot-load the new one.
- **Never let user-controlled text reach a RegExp unbounded.** Globs (ignores, exceptions,
  `*` rules) use the linear matchers in `util.js` and `highlight.js`. Regex highlight rules go
  through `looksDangerous` and `tooSlow`, and guests can't have them at all.
- **Secrets never reach the raw log.** `raw-out` masks PASS, AUTHENTICATE, OPER, WEBIRC and NickServ.
  New registration commands that carry secrets must be added there.
- **Serialisation strips CR/LF/NUL in commands and params, and filters tag names.** Keep it that way.
- **Guests are untrusted strangers.** Anything new that a WebSocket message can trigger must be
  checked against `GUEST_BLOCKED` in session.js, and must be rate-limited (`session.guestAllow()`)
  if it causes IRC traffic. Anything that makes per-guest state grow (buffers, lists) needs a cap
  (see `guestNewBufferError()`), and anything a guest can ask for without being logged in must not
  store state per request (see the signed proof-of-work challenges). `test/guest-limits.test.js`.
- The WebSocket upgrade handler and cookie parsing must never throw. One exception there takes
  the whole process, and every user's IRC connection, down.

## Style

- Plain, direct wording in the UI. No dialogs unless input is actually needed. Menus must always fit
  on screen. Keep the interface uncluttered, especially in guest mode.
- Comments explain *why*. Keep the existing tone: short, concrete, no marketing.

## Open items

- Guest (public) mode was reviewed for 1.4.16 (server side: limits, proof-of-work, proxies, WEBIRC,
  cross-user edit/delete).
- 1.4.97 reviewed client-side rendering of IRC text (no raw HTML anywhere; links only http(s)/www;
  colours from metadata must be #hex; CSP `script-src 'self'`; user content served sandboxed with nosniff),
  the IRC parser/serialiser, and `safeFetch` (every redirect hop and the connect-time address checked).
  Fixed: link-preview HTML parsing was quadratic (a hostile page froze the server ~30 s per link),
  entities outside Unicode threw, tags parsed into a plain object, middle parameters could carry a space
  or a leading ":", local-use NAT64 wasn't blocked, and an aborted media stream left a wait pending.
  `test/review-hardening.test.js`.
- Still to do before a public release: a privacy audit (what reaches third parties, logs, guest data)
  and an IRCv3 conformance audit against the specs.
