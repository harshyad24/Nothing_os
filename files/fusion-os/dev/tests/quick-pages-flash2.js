async function run() {
  Main.overview.hide();
  await sleep(1500);
  const qs = Main.panel.statusArea.quickSettings;
  qs.menu.open(false);
  await sleep(900);
  const ext = Main.extensionManager.lookup('quick-pages@local').stateObj;
  const L = ext._layout;
  log2('pages=' + L.pages);
  let visibleOff = 0, maxOp = 0, animFrames = 0, frames = 0, prevOff = [];
  const id = global.stage.connect('after-update', () => {
    frames++;
    for (const c of new Set([...L.offTiles, ...prevOff])) {
      if (L.pageTiles.includes(c)) continue;
      if (c.opacity > 0) { visibleOff++; maxOp = Math.max(maxOp, c.opacity); }
    }
    if (L.pageTiles.some(c => c.opacity > 0 && c.opacity < 255)) animFrames++;
    prevOff = [...L.offTiles];
  });
  for (let i = 0; i < 6; i++) { ext._setPage((L.page + 1) % L.pages, true); await sleep(400); }
  global.stage.disconnect(id);
  log2(`frames=${frames} off-tile-visible-frames=${visibleOff} max-opacity=${maxOp} new-page-animating-frames=${animFrames}`);
  await shot(OUTDIR + '/end.png');
}
