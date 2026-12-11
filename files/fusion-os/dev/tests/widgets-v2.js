async function run() {
  const ext = Main.extensionManager.lookup('nothing-widgets@local');
  log2('state ' + ext.state + ' ' + (ext.error || ''));
  const mgr = ext.stateObj; Main.overview.hide(); await sleep(1500);
  mgr.config.layouts = {...mgr.config.layouts, wellbeing: 'vertical', weather: 'horizontal'};
  mgr._build(); await sleep(7000);
  const W = id => mgr._widgets.find(w => w.id === id);
  const b = w => { const [x, y] = w.actor.get_transformed_position(); return [x, y, w.actor.width, w.actor.height]; };
  GLib.file_set_contents(OUTDIR + '/boxes.json', JSON.stringify({weather: b(W('weather')), wellbeing: b(W('wellbeing')), glyph: b(W('glyph'))}));
  log2('weather err=' + W('weather')._error + ' days=' + W('weather')._days.get_n_children() + ' / glyph ok=' + !!W('glyph'));
  await shot(OUTDIR + '/s.png');
}
