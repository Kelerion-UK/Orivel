#!/bin/sh
# Install (or upgrade) Orivel as a systemd service.
#
#   sudo ./deploy/install.sh
#
# Environment overrides: ORIVEL_PREFIX (/opt/orivel), ORIVEL_HOME (/var/lib/orivel),
# ORIVEL_USER (orivel), ORIVEL_PORT (9000, or 443 with a domain).
#
# Built-in HTTPS with automatic Let's Encrypt certificates (no reverse proxy needed):
#   sudo ORIVEL_DOMAIN=irc.example.com ORIVEL_EMAIL=you@example.com ./deploy/install.sh
# This serves HTTPS on 443 and redirects HTTP on 80 (both must be reachable from the internet).
set -eu

# An installation from before the rename (lumen.service) is upgraded in place, under its old names.
if [ -f /etc/systemd/system/lumen.service ] && [ ! -f /etc/systemd/system/orivel.service ]; then NAME=lumen; else NAME=orivel; fi
PREFIX="${ORIVEL_PREFIX:-${LUMEN_PREFIX:-/opt/$NAME}}"
DATA="${ORIVEL_HOME:-${LUMEN_HOME:-/var/lib/$NAME}}"
SVC_USER="${ORIVEL_USER:-${LUMEN_USER:-$NAME}}"
DOMAIN="${ORIVEL_DOMAIN:-${LUMEN_DOMAIN:-}}"
EMAIL="${ORIVEL_EMAIL:-${LUMEN_EMAIL:-}}"
PORT_SET="${ORIVEL_PORT:-${LUMEN_PORT:-}}"
if [ -n "$DOMAIN" ]; then PORT="${PORT_SET:-443}"; else PORT="${PORT_SET:-9000}"; fi
# Templates say "orivel"; installed files take this installation's name
NAMED="s#orivel#$NAME#g"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

say() { printf '\033[1;35m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root (sudo $0)"
command -v systemctl >/dev/null || die "systemd is required"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || die "Node.js 22.13+ is required (https://nodejs.org or your package manager)"
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' \
	|| die "Node.js 22.13+ is required (found $("$NODE" -v))"
"$NODE" -e 'const v=process.versions.node.split(".").map(Number),f={22:[22,23,5],24:[24,22,3],26:[26,13,1]}[v[0]];process.exit(!f||v[1]>f[1]||(v[1]===f[1]&&v[2]>=f[2])?0:1)' \
	|| printf '\033[1;33mWarning:\033[0m Node.js %s is missing security fixes — upgrade it (see "%s security")\n' "$("$NODE" -v)" "$NAME"
command -v npm >/dev/null || die "npm is required"

UPGRADE=0
[ -f /etc/systemd/system/${NAME}.service ] && UPGRADE=1

if ! id "$SVC_USER" >/dev/null 2>&1; then
	say "Creating system user $SVC_USER"
	useradd --system --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin "$SVC_USER" 2>/dev/null \
		|| adduser --system --home "$DATA" --no-create-home --shell /usr/sbin/nologin --group "$SVC_USER"
fi

VERSION="$("$NODE" -p 'require(process.argv[1]).version' "$SRC/package.json")"
REL="$PREFIX/releases/$VERSION"
say "Installing Orivel $VERSION to $REL"
mkdir -p "$PREFIX/releases" "$PREFIX/bin"
# Reinstalling the running version goes to a fresh folder so the live process is never touched.
if [ -e "$REL" ] && [ "$(readlink -f "$PREFIX/current" 2>/dev/null)" = "$(readlink -f "$REL")" ]; then REL="$REL-$(date +%s)"; fi
rm -rf "$REL.partial"
mkdir -p "$REL.partial"
tar -C "$SRC" --exclude=./node_modules --exclude=./.git -cf - . | tar -C "$REL.partial" -xf -
cd "$REL.partial"
deps() { "$NODE" -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1]));delete l.version;if(l.packages&&l.packages[""])delete l.packages[""].version;console.log(JSON.stringify(l))' "$1" 2>/dev/null; }
if [ -f client/dist/index.html ] && [ -d "$PREFIX/current/node_modules" ] && [ "$(deps package-lock.json)" = "$(deps "$PREFIX/current/package-lock.json")" ]; then
	say "Dependencies unchanged — reusing them"
	cp -a "$PREFIX/current/node_modules" .
else
	# npm runs as the service user, never root: a dependency's code must not get root. Scripts are off
	# (only fsevents, macOS-only, has one); the cache lives in a temp dir that user owns.
	NPMHOME="$(mktemp -d "$REL.npm-XXXXXX")"
	chown -R "$SVC_USER" "$REL.partial" "$NPMHOME"
	npm_as() { runuser -u "$SVC_USER" -- env HOME="$NPMHOME" npm_config_cache="$NPMHOME/npm" "$@"; }
	if [ -f client/dist/index.html ]; then
		say "Installing dependencies"
		npm_as npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null || die "npm ci failed; the lockfile is not bypassed, so nothing was installed"
	else
		say "Installing dependencies and building the web client"
		npm_as npm ci --ignore-scripts --no-audit --no-fund >/dev/null || die "npm ci failed; the lockfile is not bypassed, so nothing was installed"
		npm_as npm run build --silent || die "the web client build failed"
		npm_as npm prune --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null || die "npm prune failed"
	fi
	rm -rf "$NPMHOME"
	chown -R root:root "$REL.partial"
	chmod -R go-w "$REL.partial"
fi
runuser -u "$SVC_USER" -- env HOME="$REL.partial" "$NODE" bin/orivel.js selftest || die "the new release failed its self-test; nothing was changed"
cd /
rm -rf "$REL"
mv "$REL.partial" "$REL"
chown -R root:root "$PREFIX/releases" "$PREFIX/bin"
chmod -R go-w "$PREFIX/releases" "$PREFIX/bin"
# The launcher runs whatever "current" points at.
install -m 755 "$REL/bin/orivel.js" "$PREFIX/bin/${NAME}.js"
# The update inbox. Root-only by default; to scp releases straight into it, give it a deploy
# group (see README) — that setting is kept on upgrades.
[ -d "$PREFIX/inbox" ] || install -d -m 700 -o root -g root "$PREFIX/inbox"
mkdir -p /etc/${NAME}
[ -f /etc/${NAME}/update.json ] || cat > /etc/${NAME}/update.json <<'JSON'
{
	"publicKeys": [],
	"requireSignature": false,
	"allowUnsigned": false,
	"feedUrl": "",
	"restart": "never",
	"quitMessage": "Orivel is updating — back in a moment",
	"updateCheck": true,
	"autoUpdate": false,
	"checkEvery": "24h"
}
JSON
chmod 644 /etc/${NAME}/update.json

say "Preparing data directory $DATA"
mkdir -p "$DATA/users"
if [ ! -f "$DATA/config.json" ]; then
	cp "$REL/defaults/config.json" "$DATA/config.json"
fi
# Apply port / HTTPS choices to the config (existing settings are otherwise left alone)
ORIVEL_CFG="$DATA/config.json" ORIVEL_SET_PORT="$PORT_SET" ORIVEL_FRESH_PORT="$PORT" ORIVEL_DOMAIN="$DOMAIN" ORIVEL_EMAIL="$EMAIL" "$NODE" -e '
	const fs = require("fs");
	const f = process.env.ORIVEL_CFG;
	const c = JSON.parse(fs.readFileSync(f, "utf8"));
	const fresh = !c._installed;
	if (process.env.ORIVEL_SET_PORT || fresh || process.env.ORIVEL_DOMAIN) c.port = parseInt(process.env.ORIVEL_FRESH_PORT, 10);
	if (process.env.ORIVEL_DOMAIN) {
		const domains = process.env.ORIVEL_DOMAIN.split(",").map((s) => s.trim()).filter(Boolean);
		c.https = { ...(c.https || {}), key: "", cert: "", acme: { enabled: true, domains, email: process.env.ORIVEL_EMAIL || "", staging: false }, redirectHttp: { enabled: true, port: 80 }, hsts: true };
		c.publicUrl = c.publicUrl || "https://" + domains[0] + (c.port === 443 ? "" : ":" + c.port);
	}
	c._installed = true;
	fs.writeFileSync(f, JSON.stringify(c, null, "\t"));
'
LOW_PORT=$("$NODE" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1]));const p=[c.port,(c.https&&c.https.redirectHttp&&c.https.redirectHttp.enabled&&c.https.redirectHttp.port)||(c.https&&c.https.acme&&c.https.acme.enabled?80:0)];console.log(p.some(x=>x>0&&x<1024)?1:0)' "$DATA/config.json")
chown -R "$SVC_USER:$SVC_USER" "$DATA"
chmod 750 "$DATA"
chmod 700 "$DATA/users"

say "Installing systemd unit and the ${NAME} command"
CAP_SED="s#^\#AmbientCapabilities#\#AmbientCapabilities#"
[ "$LOW_PORT" = "1" ] && CAP_SED="s#^\#AmbientCapabilities=#AmbientCapabilities=#"
sed -e "s#@PREFIX@#$PREFIX#g" -e "s#@HOME@#$DATA#g" -e "s#@NODE@#$NODE#g" -e "s#^User=orivel#User=$SVC_USER#" -e "s#^Group=orivel#Group=$SVC_USER#" -e "$CAP_SED" -e "$NAMED" \
	"$REL/deploy/orivel.service" > /etc/systemd/system/${NAME}.service
sed -e "$NAMED" "$REL/deploy/certbot-deploy-hook.sh" > /usr/local/lib/${NAME}-certbot-hook 2>/dev/null && chmod 755 /usr/local/lib/${NAME}-certbot-hook || true
sed -e "s#@PREFIX@#$PREFIX#g" -e "s#@HOME@#$DATA#g" -e "s#@NODE@#$NODE#g" -e "s#@USER@#$SVC_USER#g" -e "$NAMED" \
	"$REL/deploy/orivel-cli.sh" > /usr/local/bin/${NAME}
chmod 755 /usr/local/bin/${NAME}
# Automatic updates: a zip dropped in $PREFIX/inbox is verified and installed (hot when possible).
for u in orivel-update.service orivel-update.path orivel-update-check.service orivel-update-check.timer orivel-backup.service orivel-backup.timer; do
	sed -e "s#@PREFIX@#$PREFIX#g" -e "$NAMED" "$REL/deploy/$u" > "/etc/systemd/system/$(echo "$u" | sed "$NAMED")"
done
systemctl daemon-reload
systemctl enable --now ${NAME}-update.path >/dev/null 2>&1 || true
# Looks for new releases (updateCheck/autoUpdate/checkEvery in /etc/orivel/update.json).
systemctl enable --now ${NAME}-update-check.timer >/dev/null 2>&1 || true
systemctl enable --now ${NAME}-backup.timer >/dev/null 2>&1 || true

if [ "$UPGRADE" -eq 1 ]; then
	# A running release that supports hot updates takes the new code without dropping IRC;
	# older ones (and incompatible updates) get a graceful restart.
	R=$(ORIVEL_HOME="$DATA" ORIVEL_PREFIX="$PREFIX" "$NODE" -e '
		import("'"$REL"'/server/updater.js").then(async (u) => {
			const r = await u.activate(process.argv[1], { home: process.env.ORIVEL_HOME, restart: "now" });
			console.log(r.note);
		}).catch((e) => { console.log("ERROR " + e.message); process.exit(1); });' "$REL") || true
	say "$R"
	case "$R" in ERROR*|"") ln -sfn "releases/$(basename "$REL")" "$PREFIX/current"; say "Restarting Orivel"; systemctl restart ${NAME} ;; esac
else
	ln -sfn "releases/$(basename "$REL")" "$PREFIX/current"
	systemctl enable --now ${NAME}
fi
# Older installs had the code directly in $PREFIX; now that "current" is in use, remove it
# (your data lives in $DATA, not here).
if [ -e "$PREFIX/current/server/cli.js" ] && [ "$(readlink -f "$SRC")" != "$(readlink -f "$PREFIX")" ]; then
	for old in server client node_modules defaults themes scripts test docs deploy package.json package-lock.json README.md LICENSE Dockerfile; do
		[ -e "$PREFIX/$old" ] && rm -rf "${PREFIX:?}/$old"
	done
fi
sleep 1
systemctl --no-pager --lines=0 status ${NAME} || true

SCHEME=http
"$NODE" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(c.https&&((c.https.acme&&c.https.acme.enabled)||(c.https.key&&c.https.cert))?0:1)' "$DATA/config.json" && SCHEME=https
cat <<MSG

Orivel is installed and running: $SCHEME on port $("$NODE" -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).port' "$DATA/config.json").
$( [ -n "$DOMAIN" ] && echo "Let's Encrypt will issue a certificate for $DOMAIN within a minute — check: sudo ${NAME} status" )

  Create a user:      sudo ${NAME} add <name>
  Change a password:  sudo ${NAME} passwd <name>
  Remove a user:      sudo ${NAME} del <name> [--purge]
  Users / status:     sudo ${NAME} list   ·   sudo ${NAME} status
  Service:            sudo systemctl start|stop|restart|reload|status ${NAME}
  Logs:               sudo journalctl -u ${NAME} -f
  Config:             $DATA/config.json  (then: sudo systemctl reload ${NAME})
  HTTPS:              built in — see README "HTTPS without a reverse proxy"

MSG
