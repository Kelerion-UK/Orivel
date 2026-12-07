# Development

Back to the [README](../README.md). See also [CLAUDE.md](../CLAUDE.md) for the rules that are easy to break.


```sh
npm test                 # protocol, SASL (RFC 7677 vectors), server and theme tests
node bin/orivel.js start & npm run dev   # Vite dev server on :5173, proxied to :9000
```

The code is organised like this:

- `server/irc/` — the protocol layer: parser, CAP/SASL/batch connection, and SCRAM
- `server/network.js` — per-network state and the IRCv3 feature layer
- `server/session.js` — per-user sessions and the WebSocket API
- `server/index.js` — HTTP, auth, uploads, link previews and the image proxy
- `client/src` — the Vue 3 single-page app (`lib/themes.js` is the theme engine)
