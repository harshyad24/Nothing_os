import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
async function run() {
  Main.overview.hide();
  await sleep(1500);
  const qs = Main.panel.statusArea.quickSettings;
  const ind = new SystemIndicator();
  for (let i = 0; i < 10; i++)
    ind.quickSettingsItems.push(new QuickToggle({title: 'Test ' + i, iconName: 'dialog-information-symbolic', checked: i % 2 === 0}));
  qs.addExternalIndicator(ind);
  await sleep(500);
  qs.menu.open(false);
  await sleep(800);
  const ext = Main.extensionManager.lookup('quick-pages@local').stateObj;
  const L = ext._layout;
  log2('pages=' + L.pages);
  let bad = 0, frames = 0;
  const id = global.stage.connect('after-update', () => {
    frames++;
    for (const c of L.offTiles)
      if (c.opacity > 0 && c.mapped) bad++;
  });
  for (let i = 0; i < 6; i++) {
    ext._setPage(L.page === 0 ? 1 : 0, true);
    await sleep(400);
  }
  global.stage.disconnect(id);
  log2(`frames=${frames} visible-off-tile-frames=${bad}`);
}
