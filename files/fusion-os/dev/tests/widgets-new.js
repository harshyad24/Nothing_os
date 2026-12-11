async function run() {
  const ext = Main.extensionManager.lookup('nothing-widgets@local');
  log2('state ' + ext.state + ' ' + (ext.error || ''));
  const mgr = ext.stateObj; Main.overview.hide(); await sleep(1500);
  await sleep(6000);                       // weather fetch
  const W = id => mgr._widgets.find(w => w.id === id);
  const box = w => { const [x, y] = w.actor.get_transformed_position(); return [Math.round(x), Math.round(y), w.actor.width, w.actor.height]; };
  log2('weather ' + JSON.stringify(box(W('weather'))) + ' err=' + W('weather')._error + ' hours=' + W('weather')._hours.get_n_children() + ' days=' + W('weather')._days.get_n_children());
  log2('wellbeing ' + JSON.stringify(box(W('wellbeing'))) + ' total=' + W('wellbeing')._total.text + ' delta=' + W('wellbeing')._delta.text);
  GLib.file_set_contents(OUTDIR + '/boxes.json', JSON.stringify({weather: box(W('weather')), wellbeing: box(W('wellbeing')), glyph: box(W('glyph'))}));
  await shot(OUTDIR + '/h.png');
  // vertical layouts
  mgr.config.layouts = {...mgr.config.layouts, weather: 'vertical', wellbeing: 'vertical'};
  mgr._build(); await sleep(6000);
  GLib.file_set_contents(OUTDIR + '/boxes_v.json', JSON.stringify({weather: box(W('weather')), wellbeing: box(W('wellbeing'))}));
  await shot(OUTDIR + '/v.png');
  // glyph effects
  const g = W('glyph'); const s = g.sync;
  log2('sync opts ' + JSON.stringify(s.opts) + ' call=' + s._call);
  s._onNotification({urgency: 2}); await sleep(450); await shot(OUTDIR + '/g-notify.png');
  await sleep(1500);
  s._call = 'mic'; s._apply(); await sleep(500); await shot(OUTDIR + '/g-call.png');
  s._call = 'camera'; s._apply(); await sleep(700); await shot(OUTDIR + '/g-video.png');
  s._call = null; s._apply();
  s._proc = {force_exit() {}}; s._cancel = null; s._levels = [0.9, 0.85, 0.7, 0.6, 0.55, 0.7, 0.5, 0.4, 0.35, 0.3, 0.2, 0.15]; s._apply(); await sleep(300); await shot(OUTDIR + '/g-music.png');
  s._proc = null; s._levels.fill(0);
  s._battery = {percentage: 64, state: 1}; s._wasCharging = false; s._charging = () => true; s._onPower(); await sleep(1500); await shot(OUTDIR + '/g-charge.png');
  GLib.file_set_contents(OUTDIR + '/gbox.json', JSON.stringify(box(g)));
}
