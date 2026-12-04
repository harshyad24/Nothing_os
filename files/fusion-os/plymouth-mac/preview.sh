#!/bin/sh
# Preview the Ubuntu Mac splash in a window — no root, nothing installed.
#   ./preview.sh [boot|shutdown] [seconds]
# Runs the real plymouthd with its X11 test renderer inside a private
# user/mount namespace, with this theme bind-mounted in.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:-boot}"
SECS="${2:-12}"
WORK="${XDG_CACHE_HOME:-$HOME/.cache}/ubuntu-mac-preview"
LIBDIR=/usr/lib/x86_64-linux-gnu/plymouth

[ -n "${DISPLAY:-}" ] || { echo "needs a graphical session (DISPLAY)"; exit 1; }
mkdir -p "$WORK/themes" "$WORK/renderers"

# the X11 renderer ships in plymouth-x11; fetch it without installing
if [ ! -f "$WORK/renderers/x11.so" ]; then
    tmp="$(mktemp -d)"
    (cd "$tmp" && apt-get download plymouth-x11 >/dev/null && dpkg-deb -x plymouth-x11_*.deb x)
    cp "$tmp/x$LIBDIR/renderers/x11.so" "$WORK/x11.so"
    rm -rf "$tmp"
fi
cp "$LIBDIR"/renderers/*.so "$WORK/renderers/"
cp "$WORK/x11.so" "$WORK/renderers/"
for d in /usr/share/plymouth/themes/*; do ln -sfn "$d" "$WORK/themes/"; done
ln -sfn "$HERE/ubuntu-mac" "$WORK/themes/ubuntu-mac"

exec unshare -rm sh -c "
  mount --bind '$WORK/themes' /usr/share/plymouth/themes &&
  mount --bind '$WORK/renderers' '$LIBDIR/renderers' &&
  mount -t tmpfs tmpfs /run/systemd || exit 1
  plymouthd --debug --no-daemon --graphical-boot --mode=$MODE --pid-file='$WORK/pid' \
            --kernel-command-line='splash plymouth.theme=ubuntu-mac' &
  sleep 0.7
  plymouth show-splash
  sleep $SECS
  plymouth quit
  wait"
