#!/bin/sh
# certbot deploy hook: copy a renewed certificate where the Orivel service user can read it,
# then tell Orivel to reload it (no restart, nobody gets disconnected).
#
#   sudo certbot certonly --standalone -d irc.example.com \
#        --deploy-hook /usr/local/lib/orivel-certbot-hook
#
# and in /var/lib/orivel/config.json:
#   "https": { "cert": "tls/fullchain.pem", "key": "tls/privkey.pem", "redirectHttp": { "enabled": true, "port": 80 } }
# (With built-in Let's Encrypt — "acme" in config.json — you don't need certbot at all.)
set -eu
DATA="${ORIVEL_HOME:-/var/lib/orivel}"
SVC_USER="${ORIVEL_USER:-orivel}"
SRC="${RENEWED_LINEAGE:?run this as a certbot --deploy-hook}"
install -d -m 700 -o "$SVC_USER" -g "$SVC_USER" "$DATA/tls"
install -m 600 -o "$SVC_USER" -g "$SVC_USER" "$SRC/fullchain.pem" "$DATA/tls/fullchain.pem.new"
install -m 600 -o "$SVC_USER" -g "$SVC_USER" "$SRC/privkey.pem" "$DATA/tls/privkey.pem.new"
mv "$DATA/tls/privkey.pem.new" "$DATA/tls/privkey.pem"
mv "$DATA/tls/fullchain.pem.new" "$DATA/tls/fullchain.pem"
systemctl reload orivel 2>/dev/null || true
