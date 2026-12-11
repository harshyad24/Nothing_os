async function run() {
  Main.overview.hide();
  await sleep(2500);
  const m = Main.extensionManager.lookup('nothing-widgets@local').stateObj;
  const W = id => m._widgets.find(w => w.id === id);
  log2('sizes: ' + m._widgets.map(w => `${w.id}=${w.width}x${w.height}`).join(' '));
  const dig = W('clock-digital'), date = W('date');
  // simulate a drag of date onto the digital clock: target detection
  date.actor.set_position(dig.actor.x + 30, dig.actor.y + 20);
  const t = m._stackTargetFor(date, date.actor);
  log2('target found: ' + (t && t.id));
  // wrong size: weather onto the clock -> no target
  const wx = W('weather'); const ox = wx.actor.x, oy = wx.actor.y;
  wx.actor.set_position(dig.actor.x, dig.actor.y);
  log2('wide onto small target: ' + m._stackTargetFor(wx, wx.actor));
  wx.actor.set_position(ox, oy);
  m._stackOnto(date, dig);
  await sleep(800);
  log2('stacks: ' + JSON.stringify(m.config.stacks) + ' units=' + m._units().length);
  // add the battery (same size) as a third
  const bat = W('battery'), st = m._stacks[0];
  bat.actor.set_position(st.actor.x + 10, st.actor.y + 10);
  log2('battery target is stack: ' + (m._stackTargetFor(bat, bat.actor) === st));
  m._stackOnto(bat, st);
  await sleep(800);
  const s2 = m._stacks[0];
  log2('stack: ' + JSON.stringify(s2.cfg) + ' visible=' + s2.widgets.map(w => w.actor.visible));
  await shot(OUTDIR + '/1-stack.png');
  s2._reveal(true); await sleep(300);
  await shot(OUTDIR + '/2-hover.png');
  s2.turn(1);
  await sleep(110);
  await shot(OUTDIR + '/3-turning.png');
  await sleep(500);
  log2('after turn: active=' + s2.active + ' ' + s2.current.id + ' visible=' + s2.widgets.map(w => w.actor.visible) + ' saved=' + JSON.stringify(m.config.stacks[0]));
  await shot(OUTDIR + '/4-after.png');
  // drag the whole stack: positions saved on the stack
  m._unstack(s2.current);
  await sleep(800);
  log2('after unstack: ' + JSON.stringify(m.config.stacks) + ' date pos=' + JSON.stringify(m.config.positions['date']) + ' battery pos=' + JSON.stringify(m.config.positions['battery']));
  m._unstackAll(m._stacks[0]);
  await sleep(800);
  log2('after unstack all: stacks=' + JSON.stringify(m.config.stacks) + ' units=' + m._units().length + ' widgets=' + m._widgets.length);
  await shot(OUTDIR + '/5-apart.png');
}
