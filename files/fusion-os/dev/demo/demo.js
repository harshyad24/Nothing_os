// Scripted walkthrough recorded by demo.sh. Real pointer moves, clicks and scrolls
// (a virtual mouse) drive the real extensions; the shell's own screen recorder films it.
import St from 'gi://St';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const kids = [];
function spawn(argv) {
  const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
  kids.push(p);
  GLib.file_set_contents(OUTDIR + '/pids', kids.map(k => k.get_identifier()).filter(Boolean).join(' '));
  return p;
}
const now = () => GLib.get_monotonic_time();
let ptr, px = 960, py = 600;
async function glide(x, y, ms = 650) {
  const x0 = px, y0 = py, n = Math.max(1, Math.round(ms / 16));
  for (let i = 1; i <= n; i++) {
    const t = i / n, e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    px = x0 + (x - x0) * e; py = y0 + (y - y0) * e;
    ptr.notify_absolute_motion(now(), px, py);
    await sleep(16);
  }
}
const center = a => { const [x, y] = a.get_transformed_position(); const [w, h] = a.get_transformed_size(); return [x + w / 2, y + h / 2]; };
async function goTo(actor, ms) { const [x, y] = center(actor); await glide(x, y, ms); }
async function click() {
  ptr.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED); await sleep(90);
  ptr.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED); await sleep(60);
}
async function wheel(dir) { ptr.notify_discrete_scroll(now(), dir, Clutter.ScrollSource.WHEEL); await sleep(30); }

// chapter captions
let cap;
async function caption(text) {
  if (!cap) {
    cap = new St.Label({style: 'font-family: "Space Grotesk"; font-size: 17px; font-weight: 600; color: white; ' +
      'background-color: rgba(10,10,10,0.82); border: 1px solid rgba(255,255,255,0.16); border-radius: 999px; padding: 9px 20px;',
      opacity: 0});
    Main.layoutManager.uiGroup.add_child(cap);
  }
  if (cap.opacity > 0) { cap.ease({opacity: 0, duration: 180}); await sleep(200); }
  cap.clutter_text.set_markup('<span foreground="#D71921">●</span>  ' + text);
  const [, w] = cap.get_preferred_width(-1);
  cap.set_position(Math.round((1920 - w) / 2), 948);
  cap.ease({opacity: 255, duration: 260});
}

async function run() {
  const c = Main.extensionManager.lookup('cartouche@dabane-ghassan.github.io').stateObj.controller;
  const nw = Main.extensionManager.lookup('nothing-widgets@local').stateObj;
  const pages = Main.extensionManager.lookup('quick-pages@local').stateObj;
  const qs = Main.panel.statusArea.quickSettings;
  const W = id => nw._widgets.find(w => w.id === id);

  // the virtual mouse appears at 0,0 (the hot corner): move it away first
  ptr = Clutter.get_default_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  ptr.notify_absolute_motion(now(), px, py);
  // startup ends in the Overview (the dock opens it): wait, then close it until it stays closed
  for (let i = 0; i < 40 && Main.layoutManager._startingUp; i++) await sleep(250);
  let calm = 0;
  for (let i = 0; i < 60 && calm < 8; i++) {
    if (Main.overview.visible || Main.overview.animationInProgress) { calm = 0; Main.overview.hide(); } else calm++;
    await sleep(250);
  }
  log2('overview visible: ' + Main.overview.visible);
  spawn(['pipewire']); await sleep(800); spawn(['wireplumber']);
  await sleep(4500);   // widgets settle, weather loads
  log2('widgets: ' + nw._widgets.map(w => w.id).join(','));

  const proxy = Main.screenshotUI._screencastProxy;
  const [ok, file] = await proxy.ScreencastAsync(OUTDIR + '/demo', {'draw-cursor': new GLib.Variant('b', true), 'framerate': new GLib.Variant('i', 30)});
  log2('recording ' + ok + ' ' + file);
  const t0 = Date.now(); const mark = m => log2(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
  try {
    // 1. hello
    await caption('Nothing OS × macOS on Ubuntu 26.04');
    await sleep(1200); await glide(1300, 520, 1200); await sleep(800);

    // 2. music in the Dynamic Island
    mark('music');
    await caption('Dynamic Island: music');
    const M = DEMO + '/media';
    spawn(['python3', DEMO + '/demo-player.py', M + '/cover.png',
      `Gymnopédie No. 1|Michael Laucke|Gymnopédies (Satie)|${M}/laucke1.flac`,
      `Gymnopédie No. 2|Michael Laucke|Gymnopédies (Satie)|${M}/laucke2.flac`]);
    await sleep(3200);
    await goTo(c.island, 900);           // hover the island: it opens with controls
    await sleep(2300);
    await goTo(c.dashboard.media._next, 500); await sleep(250); await click();
    mark('next'); await sleep(2000);
    await goTo(c.dashboard.media._play, 350); await sleep(200); await click();
    await sleep(1300); await click(); await sleep(1200);
    await glide(1250, 470, 700); await sleep(1300);

    // 3. timer + stopwatch
    mark('timer');
    await caption('Timer &amp; stopwatch in the island');
    spawn([GLib.get_home_dir() + '/.local/bin/cartouche', 'timer', '1m']);
    await sleep(2200);
    spawn([GLib.get_home_dir() + '/.local/bin/cartouche', 'stopwatch']);
    await sleep(2200);
    await goTo(c.island, 800); await sleep(1800);
    const panel = c.dashboard._chrono ?? null;
    const findBtn = (root, label) => {
      const out = [];
      const walk = a => { for (const k of a.get_children()) { if (k instanceof St.Button && k.mapped && (k.accessible_name === label)) out.push(k); walk(k); } };
      walk(root); return out[0];
    };
    const add = findBtn(c.island, 'Add one minute');
    if (add) { await goTo(add, 500); await sleep(250); await click(); mark('+1:00'); await sleep(1200); }
    const lap = findBtn(c.island, 'Lap');
    if (lap) { await goTo(lap, 450); await sleep(250); await click(); await sleep(900); await click(); mark('laps'); await sleep(1200); }
    await glide(1300, 520, 700); await sleep(1800);   // the pill keeps counting

    // 4. notifications drop below the bar
    mark('notification');
    await caption('Pop-ups drop below the top bar');
    const src = new MessageTray.Source({title: 'dot-ui-linux', iconName: 'dialog-information-symbolic'});
    Main.messageTray.add(src);
    src.addNotification(new MessageTray.Notification({source: src, title: 'dot-ui-linux', body: 'Notifications sit just under the bar'}));
    await sleep(3600);

    // 5. smart stack
    mark('stack');
    await caption('Smart stack: scroll to turn it');
    const st = nw._stacks[0];
    await goTo(st.actor, 900); await sleep(900);
    await wheel(Clutter.ScrollDirection.DOWN); await sleep(1700);
    await wheel(Clutter.ScrollDirection.DOWN); await sleep(1500);

    // 6. battery: dots <-> 24 h graph
    mark('battery');
    await caption('Battery: 40 dots or the last 24 hours');
    const bat = W('battery');
    if (st.current !== bat) { await wheel(Clutter.ScrollDirection.DOWN); await sleep(1000); }
    await glide(...center(bat.actor), 300); await sleep(500);
    await click(); await sleep(2600);
    await click(); await sleep(1600);

    // 7. paged quick settings with the FUSION_OS tiles
    mark('quick settings');
    await caption('Paged Quick Settings + FUSION_OS tiles');
    await goTo(qs, 1000); await sleep(250); await click(); await sleep(1500);
    const grid = qs.menu._grid;
    await goTo(grid, 600); await sleep(500);
    await wheel(Clutter.ScrollDirection.DOWN); await sleep(2600);
    await wheel(Clutter.ScrollDirection.UP); await sleep(1500);

    // 8. light / dark
    mark('theme');
    await caption('Light and dark: everything follows');
    const dark = grid.get_children().find(t => t.title === 'Dark Style');
    if (dark) {
      await goTo(dark, 600); await sleep(300); await click(); await sleep(1800);
      await glide(1180, 760, 700); await click(); await sleep(3200);   // close the menu, look around
      await glide(760, 380, 1200); await sleep(1500);
      await goTo(qs, 900); await sleep(200); await click(); await sleep(1100);
      await goTo(dark, 500); await sleep(300); await click(); await sleep(1500);
      await glide(1180, 760, 700); await click(); await sleep(1500);
    }

    // 9. outro
    mark('outro');
    await caption('github.com/harshyad24/dot-ui-linux');
    await glide(1400, 600, 1200); await sleep(2800);
  } catch (e) { log2('ERR in demo ' + e + '\n' + e.stack); }
  const [stopped] = await proxy.StopScreencastAsync();
  mark('stopped ' + stopped);
  await sleep(1500);
  kids.forEach(k => { try { k.force_exit(); } catch (e) {} });
}
