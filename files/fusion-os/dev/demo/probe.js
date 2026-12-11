const kids = [];
function spawn(argv) { const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE); kids.push(p); GLib.file_set_contents(OUTDIR + '/pids', kids.map(k => k.get_identifier()).join(' ')); return p; }
async function run() {
  Main.overview.hide();
  spawn(['pipewire']); await sleep(800); spawn(['wireplumber']);
  await sleep(2500);
  // screenshot speed
  let t0 = Date.now();
  for (let i = 0; i < 5; i++) await shot(OUTDIR + `/s${i}.png`);
  log2('shot ms each: ' + (Date.now() - t0) / 5);
  const ui = Main.screenshotUI;
  log2('supported: ' + ui._screencastSupported + ' owner=' + ui._screencastProxy.g_name_owner);
  try {
    const r = await ui._screencastProxy.ScreencastAsync(OUTDIR + '/probe.webm', {'draw-cursor': new GLib.Variant('b', true), 'framerate': new GLib.Variant('i', 30)});
    log2('start: ' + JSON.stringify(r));
    const seat = Clutter.get_default_backend().get_default_seat();
    const ptr = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    for (let i = 0; i < 60; i++) { ptr.notify_absolute_motion(GLib.get_monotonic_time(), 400 + i * 15, 300 + i * 5); await sleep(50); }
    const [ok] = await ui._screencastProxy.StopScreencastAsync();
    log2('stop: ' + ok);
  } catch (e) { log2('screencast err ' + e); }
  await sleep(1500);
  kids.forEach(k => k.force_exit());
}
