#!/bin/sh
# FUSION_OS boot animation — installer.
#   sudo ./install.sh          install + make it the active Plymouth theme
#   sudo ./install.sh --check  show what would change, change nothing
# Undo at any time with:  sudo ./restore.sh
#
# What it changes (and backs up first):
#   /usr/share/plymouth/themes/fusion-os/      new theme folder
#   default.plymouth alternative               points at fusion-os (previous value saved)
#   initramfs of the running kernel            rebuilt so the theme is available at boot
# It does NOT touch GRUB, the kernel command line, or the NVIDIA driver.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/fusion-os"
DEST=/usr/share/plymouth/themes/fusion-os
BACKUP=/var/backups/fusion-os
ALT=/usr/share/plymouth/themes/default.plymouth

current="$(update-alternatives --query default.plymouth 2>/dev/null | sed -n 's/^Value: //p')"
status="$(update-alternatives --query default.plymouth 2>/dev/null | sed -n 's/^Status: //p')"

echo "FUSION_OS Plymouth theme"
echo "  current theme : ${current:-none} (${status:-?})"
echo "  will install  : $DEST"
echo "  kernel cmdline: $(cat /proc/cmdline | grep -o 'quiet\|splash' | tr '\n' ' ')(needs 'splash'; already set by Ubuntu)"

[ -f "$SRC/fusion-os.plymouth" ] && [ -f "$SRC/fusion-os.script" ] || { echo "missing theme files in $SRC (run gen_assets.py)"; exit 1; }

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
cp "$SRC"/*.png "$SRC"/fusion-os.plymouth "$SRC"/fusion-os.script "$DEST.new"/
chmod 644 "$DEST.new"/*
rm -rf "$DEST"
mv "$DEST.new" "$DEST"

# 3. select it
update-alternatives --install "$ALT" default.plymouth "$DEST/fusion-os.plymouth" 100
update-alternatives --set default.plymouth "$DEST/fusion-os.plymouth"

# 4. make it available in early boot
echo "  rebuilding initramfs for $(uname -r) (takes ~30 s)..."
update-initramfs -u -k "$(uname -r)"

echo "done. Reboot to see it. Undo: sudo $HERE/restore.sh"
