# FUSION_OS — Ubuntu desktop enhancement suite

Target: MSI GF65 Thin · i7-9750H · RTX 2060 6 GB (NVIDIA 620, PRIME with Intel UHD 630) · Ubuntu 26.04 · GNOME 50 (Wayland).

Design source: `reference/FUSION_OS — Boot Animation.html` (the approved prototype).

| # | Module | Status |
|---|--------|--------|
| 1 | Cinematic boot animation (Plymouth) | built + tested; **uninstalled at user request** (stock splash restored) |
| 2 | Storage Manager | built + tested — Quick Settings tile + details page |
| 3 | Digital Wellbeing | built + tested — Quick Settings tile + details page |
| 4 | NVIDIA GPU Manager | built + tested — Quick Settings tile + details page |

## 1 · Boot animation — `plymouth/`

A Plymouth **script** theme that recreates the prototype: black screen → official Ubuntu
Circle of Friends (Yaru `distributor-logo`, white) wipes on and its nodes pop → Glyph
rings draw on and slowly counter-rotate, a sweep arc makes two turns, the tick ring
fades in clockwise → `FUSION_OS` types out with a blinking cursor → the 96-dot
loader fills with **real boot progress** (Plymouth's estimate), status `INITIALISING` → `READY`.
Shutdown/restart show `SHUTTING DOWN` / `RESTARTING` with a circling comet.
Password / question prompts and fsck messages are handled, so nothing is hidden.

The prototype's 14 s timeline is compressed to ~3 s (an NVMe boot shows the splash only
for a few seconds); geometry, colours, fonts and easing are the prototype's.
Assets are rendered for 1080p and scaled once at boot for other resolutions
(letterboxed 16:9 like the prototype — tested at 1920×1080 and 3440×1440).

```sh
cd ~/fusion-os/plymouth
./preview.sh            # watch it in a window (no root, nothing installed)
./preview.sh shutdown
sudo ./install.sh --check   # dry run
sudo ./install.sh           # install + rebuild initramfs, then reboot
sudo ./restore.sh           # back to the stock Ubuntu splash
```

- Rebuild assets after editing: `python3 gen_assets.py` (uses `render_vector.js` via gjs for the logo/typography).
- Logic lives in `script_body.script`; the generator prepends asset constants to make `fusion-os/fusion-os.script`.
- GRUB and the kernel command line are untouched (`quiet splash` is already Ubuntu's default).
- If the splash ever fails, Plymouth falls back to its text/details view; boot is not affected.

## 2 · Storage Manager — `app/`

`python3 app/fusion_os.py` (or **FUSION_OS Storage** in the app grid). GTK + WebKit window around the
HTML/CSS/JS UI in `app/ui/`; all data comes from `app/backend/storage.py` through a JSON bridge.

- Overview: real disk ring (96 dots = the disk, filled per category), category breakdown, recommendations split
  into **Safe** / **Advanced** (admin, polkit) / **Review** (your own files).
- Tabs: Large items · Duplicates (BLAKE2, on demand) · Caches & temp · Applications (size, last use, apt
  simulation before uninstall) · Leftovers (removed snaps/Flatpaks, dpkg `rc` packages, orphan folders).
- Every cleanup goes through a confirm dialog that shows the exact command; personal files go to the Trash;
  long tasks can be cancelled; the result shows space actually recovered (statvfs before/after).
- Never touches: HOME itself, standard folders, `.config`/`.local` roots, `.ssh`, `.gnupg`, keyrings, anything
  outside HOME except via apt/snap/journalctl; bootloader/systemd/network packages are never purged.
- CLI check of the backend: `cd app && python3 -m backend.storage [overview|apps|leftovers|dups]`.

## Where everything lives

No separate apps: each module is a **Quick Settings tile** (top-right menu) from the GNOME Shell extension
`~/.local/share/gnome-shell/extensions/fusion-os@local` (common.js, extension.js = Storage, wellbeing.js, gpu.js).
Each tile has a "details" entry that opens the full page (`app/fusion_os.py`, hidden from the app grid).
The shell calls `app/fusion_cli.py`; all logic is in `app/backend/`.

## 3 · Wellbeing — `backend/wellbeing.py`, tile `wellbeing.js`

- Counts the focused app; stops after 2 min without input (unless a video/game inhibits idle), on the lock
  screen, in the Activities overview, or when paused from the tile.
- SQLite at `~/.local/share/fusion-os/wellbeing.db` (mode 600): app id, name, start/end only. History kept 90 days (adjustable), delete-all button.
- Per-app daily limits: notification 5 min before and at the limit (with "Close app"), reminder every 15 min after. Apps are never closed automatically.
- GNOME's own Settings › Wellbeing (screen time total, breaks) is untouched and linked from the tile.

## 4 · GPU — `backend/gpu.py`, tile `gpu.js`

- Live Intel / RTX stats; nvidia-smi is only queried while the RTX is already awake. Shows what keeps the RTX awake.
- Per-app Intel / RTX / Default via `PrefersNonDefaultGPU` (switcheroo-control). Writes a marked copy
  (`X-Fusion-GPU=managed`) in `~/.local/share/applications`; your own launcher files are never changed.
- Profiles: Battery (choices paused + power-saver), Balanced, Performance (power-profiles-daemon).
- Driver, prime-select and modprobe settings are never touched. Rendering offload ≠ CUDA/NVENC (shown per app).
