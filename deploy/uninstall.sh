#!/bin/sh
# Remove the Orivel service. Data in ORIVEL_HOME is kept unless you pass --purge.
set -eu
# An installation from before the rename is still called lumen
if [ -f /etc/systemd/system/lumen.service ] && [ ! -f /etc/systemd/system/orivel.service ]; then NAME=lumen; else NAME=orivel; fi
PREFIX="${ORIVEL_PREFIX:-${LUMEN_PREFIX:-/opt/${NAME}}}"
DATA="${ORIVEL_HOME:-${LUMEN_HOME:-/var/lib/${NAME}}}"
SVC_USER="${ORIVEL_USER:-${LUMEN_USER:-${NAME}}}"
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
for u in ${NAME} ${NAME}-update.path ${NAME}-update-check.timer ${NAME}-backup.timer; do systemctl disable --now "$u" 2>/dev/null || true; done
for u in ${NAME}.service ${NAME}-update.service ${NAME}-update.path ${NAME}-update-check.service ${NAME}-update-check.timer ${NAME}-backup.service ${NAME}-backup.timer; do rm -f "/etc/systemd/system/$u"; done
rm -rf "/etc/systemd/system/${NAME}-update-check.timer.d"
rm -f /usr/local/bin/${NAME} /usr/local/lib/${NAME}-certbot-hook
rm -rf /etc/${NAME}
systemctl daemon-reload
rm -rf "$PREFIX"
if [ "${1:-}" = "--purge" ]; then
	rm -rf "$DATA"
	userdel "$SVC_USER" 2>/dev/null || true
	echo "Orivel removed, including all data."
else
	echo "Orivel removed. Your data is still in $DATA (run with --purge to delete it and the $SVC_USER user)."
fi
