import Clutter from 'gi://Clutter';
const T = Clutter.EventType; let tus = 1;
const mk = (type, o = {}) => ({type: () => type, get_time_us: () => tus++, get_coords: () => [o.x ?? 0, o.y ?? 0], get_button: () => 1,
  get_scroll_direction: () => o.dir, get_scroll_delta: () => [0, o.dy ?? 0]});
async function run() {
  const qs = Main.panel.statusArea.quickSettings; const L = qs.menu._grid.layout_manager;
  const ext = Main.extensionManager.lookup('quick-pages@local').stateObj;
  qs.menu.open(false); await sleep(800);
  const [a, b] = [L.pageTiles[0], L.pageTiles[1]];
  const [ax, ay] = a.get_transformed_position(), [aw, ah] = a.get_transformed_size(), [bx] = b.get_transformed_position();
  const gapX = (ax + aw + bx) / 2, midY = ay + ah / 2;
  const [hx, hy] = qs.menu._grid.get_first_child().get_transformed_position();
  log2(`gap between tiles counts: ${ext._overTiles(mk(0, {x: gapX, y: midY}))}`);
  log2(`left margin counts: ${ext._overTiles(mk(0, {x: ax - 8, y: midY}))}`);
  log2(`header row (battery/buttons) ignored: ${!ext._overTiles(mk(0, {x: hx + 30, y: hy + 10}))}`);
  ext._onDrag(null, mk(T.BUTTON_PRESS, {x: gapX, y: midY}));
  for (let i = 1; i <= 8; i++) ext._onDrag(null, mk(T.MOTION, {x: gapX - i * 10, y: midY + 2}));
  ext._onDrag(null, mk(T.BUTTON_RELEASE, {x: gapX - 80, y: midY + 2})); await sleep(300);
  log2('drag left in gap -> page ' + L.page + ' (want 1)');
  ext._onDrag(null, mk(T.BUTTON_PRESS, {x: gapX, y: midY}));
  for (let i = 1; i <= 8; i++) ext._onDrag(null, mk(T.MOTION, {x: gapX + i * 10, y: midY}));
  ext._onDrag(null, mk(T.BUTTON_RELEASE, {x: gapX + 80, y: midY})); await sleep(300);
  log2('drag right in gap -> page ' + L.page + ' (want 0)');
  ext._onScroll(mk(T.SCROLL, {dir: Clutter.ScrollDirection.DOWN})); await sleep(50);
  log2('wheel notch -> page ' + L.page + ' (want 1)');
}
