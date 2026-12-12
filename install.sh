#!/bin/bash
# Nothing × macOS desktop + FUSION_OS — one-command restore for Ubuntu (GNOME).
#
#   ./install.sh               install everything for the current user
#   ./install.sh --dry-run     show what would happen, change nothing
#   ./install.sh --check       compare this computer with the backup, change nothing
#   ./install.sh --with-data   also restore Wellbeing history + app limits
#   ./install.sh --no-settings files only, leave GNOME settings alone
#
# Per-user only: never uses sudo, never touches /etc, drivers, GRUB or partitions.
# Before replacing anything it saves the current state; undo with the printed restore.sh.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
F="$HERE/files"
H="$HOME"
DRY=0; CHECK=0; DATA=0; SETTINGS=1
for a in "$@"; do
    case "$a" in
        --dry-run) DRY=1 ;;
        --check) CHECK=1 ;;
        --with-data) DATA=1 ;;
        --no-settings) SETTINGS=0 ;;
        -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
        *) echo "Unknown option $a (see --help)"; exit 2 ;;
    esac
done

B=$'\e[1m'; R=$'\e[31m'; G=$'\e[32m'; Y=$'\e[33m'; D=$'\e[2m'; X=$'\e[0m'
say()  { echo "${B}$*${X}"; }
ok()   { echo "  ${G}✓${X} $*"; }
warn() { echo "  ${Y}!${X} $*"; }
err()  { echo "  ${R}✗${X} $*"; }
run()  { if [ $DRY = 1 ]; then echo "  ${D}would: $*${X}"; else "$@"; fi; }

[ -d "$F" ] || { err "files/ not found next to install.sh"; exit 1; }
SRC_HOME="$(cat "$F/SOURCE_HOME" 2>/dev/null || echo /home/harsh)"

# The VS Code snap and some terminals hide the real GNOME schemas; use the system ones.
export XDG_DATA_DIRS="/usr/share/ubuntu:/usr/local/share:/usr/share:/var/lib/snapd/desktop"
unset GSETTINGS_SCHEMA_DIR

# what goes where: <path in files/>  <destination under $HOME>
MAP=(
  "themes/Nothing-macOS                 .themes/Nothing-macOS"
  "themes/Nothing-macOS-Light           .themes/Nothing-macOS-Light"
  "icons/WhiteSur-grey                  .local/share/icons/WhiteSur-grey"
  "icons/WhiteSur-cursors               .local/share/icons/WhiteSur-cursors"
  "fonts/nothing                        .local/share/fonts/nothing"
  "gtk-3.0/gtk.css                      .config/gtk-3.0/gtk.css"
  "gtk-3.0/settings.ini                 .config/gtk-3.0/settings.ini"
  "gtk-4.0/gtk.css                      .config/gtk-4.0/gtk.css"
  "gtk-4.0/settings.ini                 .config/gtk-4.0/settings.ini"
  "extensions/nothing-widgets@local     .local/share/gnome-shell/extensions/nothing-widgets@local"
  "extensions/nothing-display@local     .local/share/gnome-shell/extensions/nothing-display@local"
  "extensions/quick-pages@local         .local/share/gnome-shell/extensions/quick-pages@local"
  "extensions/cartouche@dabane-ghassan.github.io  .local/share/gnome-shell/extensions/cartouche@dabane-ghassan.github.io"
  "extensions/fusion-os@local           .local/share/gnome-shell/extensions/fusion-os@local"
  "extensions/user-theme@gnome-shell-extensions.gcampax.github.com  .local/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com"
  "config/nothing-widgets/config.json   .config/nothing-widgets/config.json"
  "config/nothing-widgets/display.json  .config/nothing-widgets/display.json"
  "config/nothing-widgets/glyphs        .config/nothing-widgets/glyphs"
  "config/fusion-os/gpu.json            .config/fusion-os/gpu.json"
  "backgrounds                          .local/share/backgrounds"
  "fusion-os/app                        fusion-os/app"
  "fusion-os/README.md                  fusion-os/README.md"
  "fusion-os/reference                  fusion-os/reference"
  "fusion-os/plymouth                   fusion-os/plymouth"
  "fusion-os/plymouth-mac               fusion-os/plymouth-mac"
  "fusion-os/boot                       fusion-os/boot"
  "applications/os.fusion.Suite.desktop .local/share/applications/os.fusion.Suite.desktop"
  "cartouche/cartouche                  .local/bin/cartouche"
  "cartouche/io.github.dabane_ghassan.Cartouche.desktop  .local/share/applications/io.github.dabane_ghassan.Cartouche.desktop"
  "cartouche/io.github.dabane_ghassan.Cartouche.svg      .local/share/icons/hicolor/scalable/apps/io.github.dabane_ghassan.Cartouche.svg"
)
# files that contain the old home folder path
REWRITE=(".config/nothing-widgets/config.json" ".local/share/applications/os.fusion.Suite.desktop" ".local/share/applications/io.github.dabane_ghassan.Cartouche.desktop")
# dconf files and where they load
DCONF=(
  "desktop-interface.ini  /org/gnome/desktop/interface/"
  "wm-preferences.ini     /org/gnome/desktop/wm/preferences/"
  "mutter.ini             /org/gnome/mutter/"
  "shell-extensions.ini   /org/gnome/shell/extensions/"
)
EXT_UUIDS=(nothing-widgets@local nothing-display@local fusion-os@local quick-pages@local cartouche@dabane-ghassan.github.io user-theme@gnome-shell-extensions.gcampax.github.com)

dconf_keys_match() {  # ini, dconf path -> 0 if every key in ini equals the live value
    python3 - "$1" "$2" <<'PY'
import subprocess, sys
ini, path = sys.argv[1], sys.argv[2]
def parse(text):
    out, sec = {}, '/'
    for line in text.splitlines():
        line = line.strip()
        if line.startswith('['):
            sec = line[1:-1]
        elif '=' in line:
            k, v = line.split('=', 1)
            out[(sec, k)] = v
    return out
want = parse(open(ini).read())
have = parse(subprocess.run(['dconf', 'dump', path], capture_output=True, text=True).stdout)
diff = [f'{s}/{k}' for (s, k), v in want.items() if have.get((s, k)) != v and k != 'enabled-extensions']
print(', '.join(diff[:6]) + (' …' if len(diff) > 6 else ''))
sys.exit(1 if diff else 0)
PY
}

# ------------------------------------------------------------------ check
if [ $CHECK = 1 ]; then
    say "Comparing this computer with the backup ($(cat "$F/BACKUP_DATE" 2>/dev/null))"
    same=0; diff=0
    for m in "${MAP[@]}"; do
        read -r src dst <<<"$m"
        if [ ! -e "$H/$dst" ]; then err "missing   ~/$dst"; diff=$((diff+1)); continue; fi
        if printf '%s\n' "${REWRITE[@]}" | grep -qx "$dst"; then
            if sed "s#$SRC_HOME#$H#g" "$F/$src" | cmp -s - "$H/$dst"; then same=$((same+1)); else warn "different ~/$dst"; diff=$((diff+1)); fi
        elif diff -rq --exclude=__pycache__ --exclude=.uuid "$F/$src" "$H/$dst" >/dev/null 2>&1; then same=$((same+1))
        else warn "different ~/$dst"; diff=$((diff+1)); fi
    done
    for d in "${DCONF[@]}"; do
        read -r ini path <<<"$d"
        if out=$(dconf_keys_match "$F/dconf/$ini" "$path"); then same=$((same+1)); else warn "settings  $path: $out"; diff=$((diff+1)); fi
    done
    en=$(gsettings get org.gnome.shell enabled-extensions)
    for u in "${EXT_UUIDS[@]}"; do
        if [[ "$en" == *"'$u'"* ]]; then same=$((same+1)); else warn "extension not enabled: $u"; diff=$((diff+1)); fi
    done
    echo; say "$same identical, $diff different or missing"
    exit 0
fi

# ------------------------------------------------------------------ preflight
say "Nothing × macOS + FUSION_OS setup  (backup from $(cat "$F/BACKUP_DATE" 2>/dev/null | cut -c1-10))"
[ $DRY = 1 ] && warn "dry run: nothing will be changed"

if [ "$(id -u)" = 0 ]; then err "Run this as your normal user, not with sudo."; exit 1; fi
command -v gnome-shell >/dev/null || { err "GNOME Shell not found: this setup needs the GNOME desktop (GNOME Shell 48–50)."; exit 1; }

say "1/7 Checking the backup files"
if (cd "$F" && sha256sum --quiet --ignore-missing -c SHA256SUMS 2>/dev/null); then ok "all files intact"
else err "some files are damaged or missing (sha256 mismatch). Copy the folder again."; exit 1; fi

say "2/7 Checking this computer"
GV=$(gnome-shell --version | grep -oE '[0-9]+' | head -1)
ok "GNOME Shell $GV, Ubuntu $(. /etc/os-release; echo "$VERSION_ID")  (backup made on $(cat "$F/GNOME_VERSION" 2>/dev/null))"
for u in "${EXT_UUIDS[@]}"; do
    if ! grep -q "\"$GV\"" "$F/extensions/$u/metadata.json"; then
        warn "$u is marked for GNOME $(python3 -c 'import json,sys;print(", ".join(json.load(open(sys.argv[1]))["shell-version"]))' "$F/extensions/$u/metadata.json"), you have $GV."
        warn "  It will be installed with GNOME $GV added; if it misbehaves, disable it in the Extensions app."
        NEED_VER_PATCH=1
    fi
done
missing=()
for p in python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 zenity power-profiles-daemon switcheroo-control; do
    dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p")
done
if [ ${#missing[@]} -gt 0 ]; then
    warn "Missing packages (FUSION_OS details window / GPU tile / Glyph browse need them):"
    warn "  sudo apt install ${missing[*]}"
    warn "Install them afterwards; everything else works without them."
else ok "all needed Ubuntu packages are present"; fi
command -v nvidia-smi >/dev/null && ok "NVIDIA driver present (GPU tile + performance widget GPU stats)" \
    || warn "No NVIDIA driver: the GPU tile shows Intel only. Install the driver from 'Additional Drivers' if this PC has an NVIDIA GPU."

# GNOME settings live in the logged-in session, not in $HOME: if HOME points somewhere else
# (a test folder), never dump, load or reset them.
REAL_HOME=$(getent passwd "$(id -un)" | cut -d: -f6)
LIVE_DCONF=1
if [ "$(readlink -f "$H")" != "$(readlink -f "$REAL_HOME")" ]; then
    LIVE_DCONF=0; SETTINGS=0
    warn "HOME is not your real home folder: GNOME settings are left alone"
fi

# ------------------------------------------------------------------ safety copy of the current state
STAMP=$(date +%Y%m%d-%H%M%S)
BK="$H/.local/share/nothing-setup-backups/$STAMP"
say "3/7 Saving what is there now → ${BK/#$H/~}"
run mkdir -p "$BK/files" "$BK/dconf"
created=(); saved=()
for m in "${MAP[@]}"; do
    read -r src dst <<<"$m"
    if [ -e "$H/$dst" ]; then
        run mkdir -p "$BK/files/$(dirname "$dst")"
        run cp -a "$H/$dst" "$BK/files/$dst"
        saved+=("$dst")
    else
        created+=("$dst")
    fi
done
[ $LIVE_DCONF = 1 ] && for d in "${DCONF[@]}"; do read -r ini path <<<"$d"; [ $DRY = 1 ] || dconf dump "$path" > "$BK/dconf/$ini"; done
[ $DRY = 1 ] || [ $LIVE_DCONF = 0 ] || dconf dump /org/gnome/shell/ | grep -E '^(\[/\]|enabled-extensions=|favorite-apps=)' > "$BK/dconf/shell.ini"
if [ $DRY = 0 ]; then
    printf '%s\n' "${created[@]}" > "$BK/created.txt"
    printf '%s\n' "${saved[@]}" > "$BK/saved.txt"
    cat > "$BK/restore.sh" <<EOS
#!/bin/bash
# Puts back what was on this computer before install.sh ran on $STAMP.
set -u
BK="\$(cd "\$(dirname "\$0")" && pwd)"
export XDG_DATA_DIRS="/usr/share/ubuntu:/usr/local/share:/usr/share"; unset GSETTINGS_SCHEMA_DIR
while read -r p; do [ -n "\$p" ] && rm -rf "\$HOME/\$p" && echo "removed ~/\$p"; done < "\$BK/created.txt"
while read -r p; do [ -n "\$p" ] || continue; rm -rf "\$HOME/\$p"; mkdir -p "\$(dirname "\$HOME/\$p")"; cp -a "\$BK/files/\$p" "\$HOME/\$p"; done < "\$BK/saved.txt"
echo "restored previous files"
[ -f "\$BK/wellbeing.db.before" ] && cp -a "\$BK/wellbeing.db.before" "\$HOME/.local/share/fusion-os/wellbeing.db"
declare -A P=([desktop-interface.ini]=/org/gnome/desktop/interface/ [wm-preferences.ini]=/org/gnome/desktop/wm/preferences/ [mutter.ini]=/org/gnome/mutter/ [shell-extensions.ini]=/org/gnome/shell/extensions/)
# only touch settings that were really saved: an empty or missing dump never resets anything
for f in "\${!P[@]}"; do grep -q '=' "\$BK/dconf/\$f" 2>/dev/null || continue; dconf reset -f "\${P[\$f]}"; dconf load "\${P[\$f]}" < "\$BK/dconf/\$f"; done
grep -q '=' "\$BK/dconf/shell.ini" 2>/dev/null && dconf load /org/gnome/shell/ < "\$BK/dconf/shell.ini"
fc-cache -f >/dev/null 2>&1
echo "Restored. Log out and back in to finish."
EOS
    chmod +x "$BK/restore.sh"
fi
ok "undo later with: ${BK/#$H/~}/restore.sh"

# ------------------------------------------------------------------ files
say "4/7 Installing themes, icons, fonts, extensions, widgets and FUSION_OS"
for m in "${MAP[@]}"; do
    read -r src dst <<<"$m"
    run mkdir -p "$(dirname "$H/$dst")"
    case "$src" in
        fonts/*|backgrounds)   # merge: keep fonts/wallpapers you already have (e.g. Nothing fonts not shipped here)
            run mkdir -p "$H/$dst"; run cp -a "$F/$src/." "$H/$dst/" ;;
        *)
            [ -d "$F/$src" ] && run rm -rf "$H/$dst"
            run cp -a "$F/$src" "$H/$dst" ;;
    esac
done
for dst in "${REWRITE[@]}"; do
    [ "$SRC_HOME" != "$H" ] && run sed -i "s#$SRC_HOME#$H#g" "$H/$dst"
done
if [ "${NEED_VER_PATCH:-0}" = 1 ]; then
    for u in "${EXT_UUIDS[@]}"; do
        run python3 - "$H/.local/share/gnome-shell/extensions/$u/metadata.json" "$GV" <<'PY'
import json, sys
p, v = sys.argv[1], sys.argv[2]
m = json.load(open(p))
if v not in m['shell-version']:
    m['shell-version'].append(v)
    json.dump(m, open(p, 'w'), indent=2)
PY
    done
fi
run chmod +x "$H/fusion-os/app/fusion_os.py" "$H/fusion-os/app/fusion_cli.py"
if [ $DATA = 1 ] && [ -f "$F/data/wellbeing.db" ]; then
    if [ -f "$H/.local/share/fusion-os/wellbeing.db" ]; then
        run cp -a "$H/.local/share/fusion-os/wellbeing.db" "$BK/wellbeing.db.before"
    fi
    run mkdir -p "$H/.local/share/fusion-os"
    run cp "$F/data/wellbeing.db" "$H/.local/share/fusion-os/wellbeing.db"
    run chmod 600 "$H/.local/share/fusion-os/wellbeing.db"
    ok "Wellbeing history and limits restored"
fi
run fc-cache -f "$H/.local/share/fonts" >/dev/null
ok "files installed"

# ------------------------------------------------------------------ snap apps + VS Code
say "5/7 Window-button style for snap apps (Brave, Steam, Thunderbird…)"
linked=0
for cfg in "$H"/snap/*/current/.config "$H"/snap/steam/common/.config; do
    [ -d "$(dirname "$cfg")" ] || continue
    for v in 3.0 4.0; do
        for f in gtk.css settings.ini; do
            t="$cfg/gtk-$v/$f"
            if [ -e "$t" ] && [ ! -L "$t" ]; then continue; fi    # the app's own file: leave it
            run mkdir -p "$cfg/gtk-$v"; run ln -sfn "$H/.config/gtk-$v/$f" "$t"; linked=$((linked+1))
        done
    done
done
ok "$linked links (snaps installed later: just run install.sh again)"
tb=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("vscode.window.titleBarStyle",""))' "$F/app-tweaks.json" 2>/dev/null)
for vs in "$H"/snap/code/current/.config/Code/User/settings.json "$H/.config/Code/User/settings.json"; do
    [ -n "$tb" ] && [ -f "$vs" ] || continue
    run cp -a "$vs" "$BK/vscode-settings.json.before"
    run python3 - "$vs" "$tb" <<'PY'
import json, re, sys
p, v = sys.argv[1], sys.argv[2]
txt = open(p).read()
try:
    d = json.loads(txt)
except ValueError:
    sys.exit(0)          # settings with comments: leave it, the README says how
d['window.titleBarStyle'] = v
open(p, 'w').write(json.dumps(d, indent=4) + '\n')
PY
    ok "VS Code: native title bar"
done

# ------------------------------------------------------------------ GNOME settings
say "6/7 GNOME settings (fonts, accent, window buttons, dock, top bar)"
if [ $SETTINGS = 1 ]; then
    for d in "${DCONF[@]}"; do
        read -r ini path <<<"$d"
        run dconf load "$path" < "$F/dconf/$ini"
    done
    # enable the extensions without disabling anything that is already on
    cur=$(gsettings get org.gnome.shell enabled-extensions)
    new=$(python3 - "$cur" "$F/dconf/shell.ini" "${EXT_UUIDS[@]}" <<'PY'
import ast, re, sys
cur = sys.argv[1]
cur = [] if cur.startswith('@') else ast.literal_eval(cur)
want = re.search(r"enabled-extensions=(\[.*\])", open(sys.argv[2]).read())
want = ast.literal_eval(want.group(1)) if want else []
for u in want + sys.argv[3:]:
    if u not in cur:
        cur.append(u)
print(cur)
PY
)
    run gsettings set org.gnome.shell enabled-extensions "$new"
    fav=$(grep -oP '^favorite-apps=\K.*' "$F/dconf/shell.ini" || true)
    [ -n "$fav" ] && run gsettings set org.gnome.shell favorite-apps "$fav"
    run gsettings set org.gnome.shell disable-user-extensions false
    ok "settings applied (dark/light theme follows the system automatically)"
else
    warn "skipped (--no-settings)"
fi

# ------------------------------------------------------------------ done
say "7/7 Finished"
cat <<EOM
  ${B}Log out and back in${X} (GNOME loads new extensions at login).
  Then:
   • Widgets: right-click any widget for layout, size and "Add Widget".
   • Weather city / photo folder: right-click a widget → Widget Settings….
   • Quick Settings (top-right): Display, Storage, Wellbeing, GPU tiles.
   • Super+P: display switcher.
  Undo everything: ${BK/#$H/~}/restore.sh
EOM
