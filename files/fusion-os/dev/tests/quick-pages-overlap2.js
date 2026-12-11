import {QuickToggle, QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
async function run() {
  Main.overview.hide();
  await sleep(1500);
  const qs = Main.panel.statusArea.quickSettings;
  const ind = new SystemIndicator();
  const mts = [];
  for (let i = 0; i < 12; i++) {
    const t = i % 3 === 0 ? new QuickMenuToggle({title: 'Menu ' + i, iconName: 'dialog-information-symbolic', checked: true})
                          : new QuickToggle({title: 'Test ' + i, iconName: 'dialog-information-symbolic', checked: i % 2 === 0});
    if (t.menu) { t.menu.setHeader('dialog-information-symbolic', 'M'); t.menu.addMenuItem(new PopupMenu.PopupMenuItem('x')); mts.push(t); }
    ind.quickSettingsItems.push(t);
  }
  qs.addExternalIndicator(ind);
  await sleep(500);
  qs.menu.open(false);
  await sleep(900);
  const ext = Main.extensionManager.lookup('quick-pages@local').stateObj;
  const grid = qs.menu._grid;
  const sys = grid.get_children().find(c => c.constructor.name.includes('System'));
  const [sx, sy] = sys.get_transformed_position(); const [sw, sh] = sys.get_transformed_size();
  const [gx, gy] = grid.get_transformed_position();
  const R = {x1: sx, y1: gy - 20, x2: sx + sw, y2: sy + sh};
  log2(`watch rect ${JSON.stringify(R)} grid y ${gy}`);
  const effOp = a => { let o = 1; for (let p = a; p; p = p.get_parent()) { if (!p.visible) return 0; o *= p.opacity / 255; } return o; };
  const isIn = (a, anc) => { for (let p = a; p; p = p.get_parent()) if (p === anc) return true; return false; };
  const seen = new Map(); let phase = 'idle';
  const walk = a => {
    for (const c of a.get_children()) {
      if (c.mapped && !isIn(c, sys)) {
        const [x, y] = c.get_transformed_position(); const [w, h] = c.get_transformed_size();
        const ix = x < R.x2 && x + w > R.x1, iy = y < R.y2 && y + h > R.y1;
        if (ix && iy && c !== grid && effOp(c) > 0.02 && c.get_n_children() === 0 || (c.style_class ?? '').length > 0) {
          const name = `${phase}: ${c.constructor.name}.${c.style_class ?? ''} [${Math.round(x)},${Math.round(y)} ${Math.round(w)}x${Math.round(h)}] op=${effOp(c).toFixed(2)} ty=${c.translation_y}`;
          seen.set(name, (seen.get(name) ?? 0) + 1);
        }
      }
      walk(c);
    }
  };
  const id = global.stage.connect('after-update', () => walk(qs.menu.box));
  phase = 'page'; for (let i = 0; i < 4; i++) { ext._setPage((ext._layout.page + 1) % ext._layout.pages, true); await sleep(350); }
  phase = 'page-back'; for (let i = 0; i < 4; i++) { ext._setPage(Math.max(0, ext._layout.page - 1), true); await sleep(350); }
  ext._setPage(0, false); await sleep(300);
  phase = 'menu';
  mts[0].menu.open(true); await sleep(600); mts[0].menu.close(true); await sleep(600);
  phase = 'menu-on-page2';
  ext._setPage(1, true); await sleep(400);
  const m2 = mts.find(m => ext._layout.pageTiles.includes(m));
  m2?.menu.open(true); await sleep(600); phase='page-while-menu'; ext._setPage(2, true); await sleep(600);
  global.stage.disconnect(id);
  for (const [k, v] of seen) log2(`${v}x ${k}`);
}
