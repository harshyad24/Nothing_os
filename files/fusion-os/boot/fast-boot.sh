#!/bin/sh
# Boot straight into Ubuntu instead of stopping at the GRUB menu (dual-boot).
#   sudo ./fast-boot.sh          enable
#   sudo ./fast-boot.sh --undo   show the menu again
#
# Why the menu appears: /etc/grub.d/30_os-prober forces "timeout_style=menu,
# timeout=10" whenever it finds Windows. This adds /etc/grub.d/99_fast_boot,
# which runs after it and switches the menu back to hidden.
# Windows is still there: tap Esc (or hold Shift) while booting to get the menu,
# or press F11 at the MSI logo for the firmware boot menu.
set -eu
F=/etc/grub.d/99_fast_boot
[ "$(id -u)" -eq 0 ] || { echo "run with sudo"; exit 1; }
if [ "${1:-}" = "--undo" ]; then
    rm -f "$F"
else
    cat > "$F" <<'G'
#!/bin/sh
# added by ~/fusion-os/boot/fast-boot.sh: hide the GRUB menu even with Windows installed
cat <<'X'
if [ "${recordfail}" != 1 ]; then
  set timeout_style=hidden
  set timeout=0
fi
X
G
    chmod 755 "$F"
fi
update-grub
echo "done. Reboot to see it.$( [ -f "$F" ] && echo ' Need Windows? Tap Esc while booting.' )"
