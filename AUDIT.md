# Customisation audit (5 Dec 2026)

Every change made to this Ubuntu 26.04 / GNOME 50 install since setup (2 Dec 2026),
whether it is in the backup, and where it lives.
✔ = in this package · ✖ = intentionally not included · ↺ = recreated automatically

## Per-user files (home folder)
| ✔ | Path | Notes |
|---|---|---|
| ✔ | `~/.themes/Nothing-macOS`, `~/.themes/Nothing-macOS-Light` | GTK 3/4 + GNOME Shell theme |
| ✖ | `~/.themes/WhiteSur-Dark-solid` | downloaded during setup, not used |
| ✔ | `~/.local/share/icons/WhiteSur-grey`, `WhiteSur-cursors` | |
| ✖ | `~/.local/share/icons/hicolor/*steam*` | made by Steam |
| ✔ | `~/.local/share/fonts/nothing/` | Space Grotesk, Space Mono, Doto, Ndot, NType 82 |
| ✔ | `~/.config/gtk-3.0/{gtk.css,settings.ini}`, `~/.config/gtk-4.0/{gtk.css,settings.ini}` | window buttons, accent |
| ↺ | `~/snap/*/current/.config/gtk-{3,4}.0/*` | symlinks to the files above; installer recreates them |
| ✔ | `~/.local/share/gnome-shell/extensions/nothing-widgets@local` | widgets (incl. Screen Time, weather forecast) + Glyph Matrix (`glyph.js`, built-in glyphs in `assets/glyphs`). Glyph sync was removed. |
| ✔ | `~/.local/share/gnome-shell/extensions/nothing-display@local` | Display tile, Super+P |
| ✔ | `~/.local/share/gnome-shell/extensions/fusion-os@local` | Storage / Wellbeing / GPU tiles |
| ✔ | `~/.local/share/gnome-shell/extensions/quick-pages@local` | Quick Settings: 3 rows per page |
| ✔ | `~/.local/share/gnome-shell/extensions/cartouche@dabane-ghassan.github.io` | Dynamic Island (third-party, v1.0.6) |
| ✔ | `~/.local/bin/cartouche`, Cartouche `.desktop` + icon | Cartouche settings/control command |
| ✖ | `~/.cache/cartouche/` | album-art cache |
| ✔ | `~/.local/share/gnome-shell/extensions/user-theme@…` | |
| ✔ | `~/.config/nothing-widgets/config.json`, `display.json`, `glyphs/` (14) | |
| ✔ | `~/.config/fusion-os/gpu.json` | profile: performance |
| ✔ | `~/fusion-os/app`, `README.md`, `reference/`, `plymouth/` | FUSION_OS backend + UI, old boot-splash source |
| ✔ | `~/fusion-os/plymouth-mac/` | Ubuntu Mac splash: theme, assets, `install.sh`/`restore.sh` |
| ✔ | `~/fusion-os/boot/fast-boot.sh` | GRUB fast boot (`--undo` to remove) |
| ✖ | `~/fusion-os/dev/` | headless test harness, development only |
| ✖ | `~/fusion-os/backups/nvme0n1-gpt-*.bin` | partition table of *this* disk before the merge: useful only here |
| ✔ | `~/.local/share/applications/os.fusion.Suite.desktop` | hidden launcher |
| ↺ | `~/.local/share/applications/*` with `X-Fusion-GPU=managed` | per-app GPU choices, recreated from the GPU tile |
| ✖ | `~/.local/share/applications/FIFA 22.desktop` etc. | made by Steam |
| ✔ (opt.) | `~/.local/share/fusion-os/wellbeing.db` | `--with-data` |
| ✔ | `~/.local/share/backgrounds/` | |
| ✔ | VS Code `window.titleBarStyle: native` | `app-tweaks.json` |

## GNOME settings (dconf) ✔
* `/org/gnome/desktop/interface/`: accent red, prefer-dark, fonts, themes, cursor, weekday clock, hot corners
* `/org/gnome/desktop/wm/preferences/`: `appmenu:minimize,maximize,close`, title font
* `/org/gnome/mutter/`: edge-tiling off, tiled-left/right keys cleared
* `/org/gnome/shell/extensions/`: dash-to-dock, appindicator, ding, tiling-assistant, user-theme
* `/org/gnome/shell/`: `enabled-extensions` (merged, never removed), `favorite-apps`

## System-level (outside home) ✖
| Change | Status |
|---|---|
| NVIDIA 620 open driver, HWE kernel, restricted addons | from the Ubuntu installer |
| `systemd-container` package (3 Dec) | installed for headless testing, not needed by the desktop |
| Root partition grown by 8 GB | one-off; partition table backup in `~/fusion-os/backups/` |
| FUSION_OS Plymouth splash | installed then removed at your request; source kept |
| `/etc/grub.d/99_fast_boot` (5 Dec) | hides the GRUB menu (Esc shows it); from `~/fusion-os/boot/fast-boot.sh` |
| `/usr/share/plymouth/themes/ubuntu-mac` + default-theme alternative | Ubuntu Mac splash; old settings in `/var/backups/ubuntu-mac-splash` |
| `/etc/systemd/system/ubuntu-mac-chime.service`, `/usr/local/lib/ubuntu-mac/` (`chime.sh`, `finish.sh`), `/usr/share/sounds/ubuntu-mac/` | moves the boot bar in real time (never delays boot) |
| `/etc/systemd/system/gdm.service.d/ubuntu-mac-finish.conf` | gdm glides the bar to 100 % right before the login screen |
| `/etc/ubuntu-mac/no-chime` | boot sound off (your request) |
| `ec_sys` keyboard test | module unloaded, EC value restored; nothing persists |
| Snap user services (`snap.*`) | Ubuntu defaults, not customisation |
