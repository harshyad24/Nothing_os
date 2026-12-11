async function run() {
  Main.overview.hide();
  await sleep(3500);
  const m = Main.extensionManager.lookup('nothing-widgets@local').stateObj;
  const b = m._widgets.find(w => w.id === 'battery');
  const a = b.actor;
  const col = a.get_first_child();
  log2(`card ${a.x},${a.y} ${a.width}x${a.height} content-pref-h=${col.get_preferred_height(a.width - 28)[1]}`);
  await shot(OUTDIR + '/dots.png');
  b.activate(); await sleep(300);
  await shot(OUTDIR + '/graph.png');
  b.activate();
  log2(JSON.stringify([a.x, a.y]));
}
