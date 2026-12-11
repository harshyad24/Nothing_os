import {QuickToggle, QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
async function run() {
  Main.overview.hide();
  await sleep(1500);
  const qs = Main.panel.statusArea.quickSettings;
  const ind = new SystemIndicator();
  const mt = new QuickMenuToggle({title: 'Menu tile', iconName: 'dialog-information-symbolic', checked: true});
  mt.menu.setHeader('dialog-information-symbolic', 'Menu tile');
  mt.menu.addMenuItem(new PopupMenu.PopupMenuItem('Item one'));
  ind.quickSettingsItems.push(mt);
  for (let i = 0; i < 10; i++)
    ind.quickSettingsItems.push(new QuickToggle({title: 'Test ' + i, iconName: 'dialog-information-symbolic', checked: i % 2 === 0}));
  qs.addExternalIndicator(ind);
  await sleep(500);
  qs.menu.open(false);
  await sleep(900);
  const ext = Main.extensionManager.lookup('quick-pages@local').stateObj;
  const box = qs.menu.box;
  const [bx, by] = box.get_transformed_position(); const [bw, bh] = box.get_transformed_size();
  log2(`menu box ${bx} ${by} ${bw} ${bh}`);
  // system row
  const sys = qs.menu._grid.get_children().find(c => c.constructor.name.includes('System'));
  if (sys) { const [sx, sy] = sys.get_transformed_position(); const [sw, sh] = sys.get_transformed_size(); log2(`system row ${sx} ${sy} ${sw} ${sh}`); }
  await shot(OUTDIR + '/a00.png');
  ext._setPage(1, true);
  for (let i = 1; i <= 8; i++) await shot(OUTDIR + `/a${String(i).padStart(2,'0')}.png`);
  await sleep(500);
  ext._setPage(0, true);
  await sleep(500);
  await shot(OUTDIR + '/b00.png');
  mt.menu.open(true);
  for (let i = 1; i <= 10; i++) await shot(OUTDIR + `/b${String(i).padStart(2,'0')}.png`);
  await sleep(400);
  mt.menu.close(true);
  for (let i = 11; i <= 20; i++) await shot(OUTDIR + `/b${String(i).padStart(2,'0')}.png`);
}
