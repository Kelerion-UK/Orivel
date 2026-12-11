#!/bin/sh
# /usr/local/bin/orivel — runs the Orivel CLI as the service user so it can reach
# the control socket and data directory. Installed by deploy/install.sh.
ORIVEL_HOME="${ORIVEL_HOME:-@HOME@}"
NODE="@NODE@"
APP="@PREFIX@/bin/orivel.js"
SVC_USER="@USER@"

# Service-control shortcuts
case "$1" in
	stop)
		exec systemctl stop orivel ;;
	start)
		# `orivel start` from a shell means "start the service"; systemd itself runs the app directly.
		if [ -t 1 ] && [ -z "$ORIVEL_FOREGROUND" ]; then exec systemctl start orivel; fi ;;
esac

# import/export read or write files outside Orivel's data dir (e.g. /etc/thelounge, your home
# directory), so they start as root and switch to the service user for Orivel's own files.
# update/rollback/restart/auto-update/update-check install code, change update.json or control systemd, so they stay root (the service itself
# can never write to @PREFIX@).
case "$1" in
	update|rollback|restart|auto-update|update-check)
		[ "$(id -u)" -eq 0 ] || exec sudo "$0" "$@"
		exec env ORIVEL_HOME="$ORIVEL_HOME" ORIVEL_PREFIX="@PREFIX@" ORIVEL_SERVICE_USER="$SVC_USER" "$NODE" "$APP" "$@" ;;
esac
if { [ "$1" = "import-thelounge" ] || [ "$1" = "export" ]; } && [ "$(id -u)" -eq 0 ]; then
	exec env ORIVEL_HOME="$ORIVEL_HOME" ORIVEL_SERVICE_USER="$SVC_USER" "$NODE" "$APP" "$@"
fi

if [ "$(id -un)" = "$SVC_USER" ]; then
	exec env ORIVEL_HOME="$ORIVEL_HOME" "$NODE" "$APP" "$@"
elif [ "$(id -u)" -eq 0 ]; then
	if command -v runuser >/dev/null 2>&1; then
		exec runuser -u "$SVC_USER" -- env ORIVEL_HOME="$ORIVEL_HOME" "$NODE" "$APP" "$@"
	fi
	exec su -s /bin/sh "$SVC_USER" -c 'h=$0; n=$1; a=$2; shift 2; exec env ORIVEL_HOME="$h" "$n" "$a" "$@"' "$ORIVEL_HOME" "$NODE" "$APP" "$@"
else
	exec sudo -u "$SVC_USER" env ORIVEL_HOME="$ORIVEL_HOME" "$NODE" "$APP" "$@"
fi
