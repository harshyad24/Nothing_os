#!/bin/bash
# Dev tool: run GNOME Shell headless with some of your extensions and a test body.
#   harness.sh "<uuid list>" BODYFILE OUTDIR
# BODYFILE defines `async function run()`; helpers: sleep(ms), shot(path), log2(msg), OUTDIR, Main.
UUIDS="$1"; BODY="$2"; OUT="$3"
rm -rf "$OUT"; T=$(mktemp -d /tmp/fos-harness.XXXX)
mkdir -p $T/{config,data/gnome-shell/extensions/fostest@local,run,cache} "$OUT"; chmod 700 $T/run
for u in $UUIDS; do cp -a ~/.local/share/gnome-shell/extensions/$u $T/data/gnome-shell/extensions/; done
cp -a ~/.themes $T/data/themes 2>/dev/null
mkdir -p $T/data/fusion-os; cp -a ~/.local/share/fusion-os/. $T/data/fusion-os/ 2>/dev/null; mkdir -p $T/config/nothing-widgets $T/config/fusion-os; cp -a ~/.config/nothing-widgets/. $T/config/nothing-widgets/ 2>/dev/null; cp -a ~/.config/fusion-os/. $T/config/fusion-os/ 2>/dev/null; ln -s ~/.local/share/fonts $T/data/fonts 2>/dev/null
echo '{"uuid":"fostest@local","name":"t","description":"t","shell-version":["50"]}' > $T/data/gnome-shell/extensions/fostest@local/metadata.json
{ cat <<'J'
import GLib from 'gi://GLib'; import Gio from 'gi://Gio'; import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return false; }));
async function shot(path) {
  const f = Gio.File.new_for_path(path); const st = f.replace(null, false, 0, null);
  await new Shell.Screenshot().screenshot(false, st); st.close(null);
}
function log2(m) { GLib.file_set_contents(OUTDIR + '/log.txt', (globalThis.__l = (globalThis.__l || '') + m + '\n')); }
export default class { enable() { (async () => { try { await sleep(2500); await run(); } catch (e) { log2('ERR ' + e + '\n' + e.stack); } log2('DONE'); })(); } disable() {} }
J
echo "const OUTDIR = '$OUT';"
cat "$BODY"; } > $T/data/gnome-shell/extensions/fostest@local/extension.js
mkdir -p $T/config/glib-2.0/settings
list=$(for u in $UUIDS fostest@local; do printf "'%s'," $u; done)
printf "[org/gnome/shell]\nenabled-extensions=[%s]\ndisable-user-extensions=false\n[org/gnome/desktop/interface]\ncolor-scheme='prefer-dark'\naccent-color='red'\n[org/gnome/shell/extensions/user-theme]\nname='Nothing-macOS'\n" "${list%,}" > $T/config/glib-2.0/settings/keyfile
env -i HOME=$HOME PATH=$PATH USER=$USER XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_RUNTIME_DIR=$T/run XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state \
  XDG_DATA_DIRS=/usr/share/ubuntu:/usr/share/gnome:/usr/share GSETTINGS_BACKEND=keyfile \
  timeout 40 dbus-run-session -- gnome-shell --headless --wayland --no-x11 --virtual-monitor 1920x1080 > "$OUT/shell.log" 2>&1 &
pid=$!
for i in $(seq 1 38); do sleep 1; grep -q DONE "$OUT/log.txt" 2>/dev/null && break; done
kill $pid 2>/dev/null; wait $pid 2>/dev/null; sleep 1; rm -rf $T
cat "$OUT/log.txt" 2>/dev/null
