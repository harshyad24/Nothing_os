async function run() {
  Main.overview.hide();
  await sleep(3500);
  const m = Main.extensionManager.lookup('nothing-widgets@local').stateObj;
  const W = id => m._widgets.find(w => w.id === id);
  const pos = id => { const a = W(id).actor; return [a.x, a.y, a.width, a.height]; };
  log2('battery: ' + JSON.stringify(pos('battery')) + ' cfg=' + JSON.stringify(m.config.positions.battery) + ' sizes=' + JSON.stringify(m.config.sizes?.battery));
  // overlaps among all widgets
  const all = m._widgets.map(w => [w.id, ...pos(w.id)]);
  const ov = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if (a[1] < b[1] + b[3] && a[1] + a[3] > b[1] && a[2] < b[2] + b[4] && a[2] + a[4] > b[2]) ov.push(a[0] + '/' + b[0]);
  }
  log2('overlaps: ' + JSON.stringify(ov));
  const b = W('battery');
  log2('battery texts: ' + [b._pct.text, b._untilLabel.text, b._until.text, b._h.text, b._m.text, b._delta.text, b._power.text, b._status.text].join(' | ') + ' history=' + b._history.length);
  const crop = async (name, id) => { await shot(OUTDIR + `/${name}.png`); log2(`${name} rect ${JSON.stringify(pos(id))}`); };
  await crop('bat-dots-dark', 'battery');
  b.activate(); await sleep(300);
  await crop('bat-graph-dark', 'battery');
  // screen time: vertical (user's) first, then horizontal
  await crop('wb-vertical-dark', 'wellbeing');
  m._setLayout('wellbeing', 'horizontal'); await sleep(2500);
  await crop('wb-horizontal-dark', 'wellbeing');
  const s = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
  s.set_string('color-scheme', 'default'); await sleep(2500);
  await crop('wb-horizontal-light', 'wellbeing');
  await crop('bat-graph-light', 'battery');
  W('battery').activate(); await sleep(300);
  await crop('bat-dots-light', 'battery');
  // compact switch via menu action
  m._setLayout('battery', 'compact'); await sleep(1500);
  log2('compact: ' + JSON.stringify(pos('battery')));
}
