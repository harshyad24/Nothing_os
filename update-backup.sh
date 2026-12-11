#!/bin/bash
# Re-collects every customization from THIS computer into ./files (run any time you change something).
# Read-only on the system: it only copies files and reads settings.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
F="$HERE/files"
H="$HOME"
echo "Collecting customizations from $H into $F"
rm -rf "$F.new"; mkdir -p "$F.new"
N="$F.new"

copy() {  # copy SRC (relative to $HOME) into files/ DEST
    local src="$H/$1" dst="$N/$2"
    if [ -e "$src" ]; then mkdir -p "$(dirname "$dst")"; cp -a "$src" "$dst"; echo "  + $1"
    else echo "  - (missing) $1"; fi
}

echo "[themes, icons, cursor, fonts]"
copy .themes/Nothing-macOS                        themes/Nothing-macOS
copy .themes/Nothing-macOS-Light                  themes/Nothing-macOS-Light
copy .local/share/icons/WhiteSur-grey             icons/WhiteSur-grey
copy .local/share/icons/WhiteSur-cursors          icons/WhiteSur-cursors
copy .local/share/fonts/nothing                   fonts/nothing
rm -f "$N/fonts/nothing/.uuid"

echo "[GTK window buttons + colours]"
for v in 3.0 4.0; do
    copy .config/gtk-$v/gtk.css                   gtk-$v/gtk.css
    copy .config/gtk-$v/settings.ini              gtk-$v/settings.ini
done

echo "[GNOME Shell extensions]"
for e in nothing-widgets@local nothing-display@local fusion-os@local quick-pages@local cartouche@dabane-ghassan.github.io user-theme@gnome-shell-extensions.gcampax.github.com; do
    copy .local/share/gnome-shell/extensions/$e   extensions/$e
done
find "$N/extensions" -name '__pycache__' -prune -exec rm -rf {} +

echo "[widget / display / GPU settings, glyphs]"
copy .config/nothing-widgets/config.json          config/nothing-widgets/config.json
copy .config/nothing-widgets/display.json         config/nothing-widgets/display.json
copy .config/nothing-widgets/glyphs               config/nothing-widgets/glyphs
copy .config/fusion-os/gpu.json                   config/fusion-os/gpu.json

echo "[wallpapers]"
copy .local/share/backgrounds                     backgrounds

echo "[FUSION_OS suite: Storage / Wellbeing / GPU backend + UI]"
mkdir -p "$N/fusion-os"
for d in app README.md reference plymouth plymouth-mac boot dev; do copy fusion-os/$d fusion-os/$d; done
find "$N/fusion-os" -name '__pycache__' -prune -exec rm -rf {} +
copy .local/share/applications/os.fusion.Suite.desktop applications/os.fusion.Suite.desktop
# Cartouche (Dynamic Island) command + launcher + icon
copy .local/bin/cartouche                                         cartouche/cartouche
copy .local/share/applications/io.github.dabane_ghassan.Cartouche.desktop  cartouche/io.github.dabane_ghassan.Cartouche.desktop
copy .local/share/icons/hicolor/scalable/apps/io.github.dabane_ghassan.Cartouche.svg  cartouche/io.github.dabane_ghassan.Cartouche.svg

echo "[personal data: Wellbeing history + limits (restored only with --with-data)]"
if [ -f "$H/.local/share/fusion-os/wellbeing.db" ]; then
    mkdir -p "$N/data"
    python3 -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d)" \
        "$H/.local/share/fusion-os/wellbeing.db" "$N/data/wellbeing.db" && echo "  + wellbeing.db (consistent snapshot)"
fi

echo "[GNOME settings (dconf)]"
mkdir -p "$N/dconf"
dump() { dconf dump "$1" > "$N/dconf/$2.ini" && echo "  + $1"; }
dump /org/gnome/desktop/interface/        desktop-interface
dump /org/gnome/desktop/wm/preferences/   wm-preferences
dump /org/gnome/mutter/                   mutter
dump /org/gnome/shell/extensions/         shell-extensions
# only the meaningful top-level shell keys (not app-grid order, versions…)
dconf dump /org/gnome/shell/ | python3 -c '
import sys
keep = ("enabled-extensions", "favorite-apps")
out, sec = ["[/]"], None
for line in sys.stdin:
    line = line.rstrip("\n")
    if line.startswith("["):
        sec = line
        continue
    if sec == "[/]" and line.split("=", 1)[0] in keep:
        out.append(line)
print("\n".join(out))' > "$N/dconf/shell.ini"; echo "  + /org/gnome/shell/ (extensions + dock favourites)"

echo "[app tweaks]"
python3 - "$N/app-tweaks.json" <<'PY'
import json, glob, os, sys
tweaks = {}
for p in glob.glob(os.path.expanduser('~/snap/code/*/.config/Code/User/settings.json')) + [os.path.expanduser('~/.config/Code/User/settings.json')]:
    try:
        v = json.load(open(p)).get('window.titleBarStyle')
    except Exception:
        continue
    if v:
        tweaks['vscode.window.titleBarStyle'] = v
json.dump(tweaks, open(sys.argv[1], 'w'), indent=1)
print('  + VS Code:', tweaks or 'none')
PY

echo "$H" > "$N/SOURCE_HOME"
date -Iseconds > "$N/BACKUP_DATE"
gnome-shell --version 2>/dev/null > "$N/GNOME_VERSION" || true
( cd "$N" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
rm -rf "$F"; mv "$N" "$F"
du -sh "$F" | awk '{print "Done: " $1 " in files/"}'
