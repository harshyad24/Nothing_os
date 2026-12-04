#!/bin/sh
# FUSION_OS boot animation — restore the original Ubuntu splash.
#   sudo ./restore.sh
set -eu

DEST=/usr/share/plymouth/themes/fusion-os
BACKUP=/var/backups/fusion-os
[ "$(id -u)" -eq 0 ] || { echo "run with sudo"; exit 1; }

prev=""; prev_status="auto"
if [ -f "$BACKUP/previous-theme" ]; then
    prev="$(sed -n 1p "$BACKUP/previous-theme")"
    prev_status="$(sed -n 2p "$BACKUP/previous-theme")"
fi

update-alternatives --remove default.plymouth "$DEST/fusion-os.plymouth" 2>/dev/null || true
if [ "$prev_status" = "manual" ] && [ -n "$prev" ] && [ -f "$prev" ]; then
    update-alternatives --set default.plymouth "$prev"
else
    update-alternatives --auto default.plymouth      # Ubuntu default (bgrt: firmware logo + spinner)
fi
rm -rf "$DEST"
[ -f "$BACKUP/plymouthd.conf" ] && cp -p "$BACKUP/plymouthd.conf" /etc/plymouth/plymouthd.conf

echo "rebuilding initramfs for $(uname -r)..."
update-initramfs -u -k "$(uname -r)"
rm -rf "$BACKUP"
echo "restored: $(update-alternatives --query default.plymouth | sed -n 's/^Value: //p')"
