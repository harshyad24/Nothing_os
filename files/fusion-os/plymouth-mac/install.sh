#!/bin/sh
# Ubuntu Mac boot splash — installer.
#   sudo ./install.sh          install + make it the active Plymouth theme
#   sudo ./install.sh --check  show what would change, change nothing
#   sudo ./install.sh --with-chime also play the startup sound (default: silent)
# Undo at any time with:  sudo ./restore.sh
#
# What it changes (and backs up first):
#   /usr/share/plymouth/themes/ubuntu-mac/      new theme folder
#   default.plymouth alternative               points at ubuntu-mac (previous value saved)
#   initramfs of the running kernel            rebuilt so the theme is available at boot
# It does NOT touch GRUB, the kernel command line, or the NVIDIA driver.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/ubuntu-mac"
DEST=/usr/share/plymouth/themes/ubuntu-mac
BACKUP=/var/backups/ubuntu-mac-splash
ALT=/usr/share/plymouth/themes/default.plymouth

current="$(update-alternatives --query default.plymouth 2>/dev/null | sed -n 's/^Value: //p')"
status="$(update-alternatives --query default.plymouth 2>/dev/null | sed -n 's/^Status: //p')"

echo "Ubuntu Mac Plymouth theme"
echo "  current theme : ${current:-none} (${status:-?})"
echo "  will install  : $DEST"
echo "  kernel cmdline: $(cat /proc/cmdline | grep -o 'quiet\|splash' | tr '\n' ' ')(needs 'splash'; already set by Ubuntu)"

[ -f "$SRC/ubuntu-mac.plymouth" ] && [ -f "$SRC/ubuntu-mac.script" ] || { echo "missing theme files in $SRC (run: gjs -m render.js ubuntu-logo.svg ubuntu-mac)"; exit 1; }

if [ "${1:-}" = "--check" ]; then
    echo "check only: nothing changed."
    exit 0
fi
[ "$(id -u)" -eq 0 ] || { echo "run with sudo"; exit 1; }

# 1. backup (only the first time, so restore always returns to the original)
mkdir -p "$BACKUP"
if [ ! -f "$BACKUP/previous-theme" ]; then
    printf '%s\n%s\n' "$current" "$status" > "$BACKUP/previous-theme"
    [ -f /etc/plymouth/plymouthd.conf ] && cp -p /etc/plymouth/plymouthd.conf "$BACKUP/plymouthd.conf"
    echo "  backup        : $BACKUP"
fi

# 2. theme files
rm -rf "$DEST.new"
mkdir -p "$DEST.new"
cp "$SRC"/*.png "$SRC"/ubuntu-mac.plymouth "$SRC"/ubuntu-mac.script "$DEST.new"/
chmod 644 "$DEST.new"/*
rm -rf "$DEST"
mv "$DEST.new" "$DEST"

# 3. select it
update-alternatives --install "$ALT" default.plymouth "$DEST/ubuntu-mac.plymouth" 100
update-alternatives --set default.plymouth "$DEST/ubuntu-mac.plymouth"

# 3b. bar driver (+ optional startup chime). The service moves the bar in real time without
#     delaying the boot; gdm runs finish.sh as it starts, so the bar reaches 100 % right before
#     the login screen. Sound only with --with-chime.
if [ -f "$HERE/chime/chime.sh" ]; then
    install -Dm644 "$HERE/chime/startup.wav" /usr/share/sounds/ubuntu-mac/startup.wav
    install -Dm755 "$HERE/chime/chime.sh" /usr/local/lib/ubuntu-mac/chime.sh
    install -Dm755 "$HERE/chime/finish.sh" /usr/local/lib/ubuntu-mac/finish.sh
    install -Dm644 "$HERE/chime/ubuntu-mac-chime.service" /etc/systemd/system/ubuntu-mac-chime.service
    install -Dm644 "$HERE/chime/gdm-finish.conf" /etc/systemd/system/gdm.service.d/ubuntu-mac-finish.conf
    systemctl daemon-reload
    systemctl enable ubuntu-mac-chime.service
    mkdir -p /etc/ubuntu-mac
    if [ "${1:-}" = "--with-chime" ]; then
        rm -f /etc/ubuntu-mac/no-chime
        echo "  startup chime : on"
    else
        touch /etc/ubuntu-mac/no-chime
        echo "  startup chime : off (bar still completes; sound: sudo ./install.sh --with-chime)"
    fi
fi

# 4. make it available in early boot
echo "  rebuilding initramfs for $(uname -r) (takes ~30 s)..."
update-initramfs -u -k "$(uname -r)"

echo "done. Reboot to see it. Undo: sudo $HERE/restore.sh"
