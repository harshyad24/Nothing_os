async function run() {
  Main.overview.hide();
  await sleep(1500);
  const c = Main.extensionManager.lookup('cartouche@dabane-ghassan.github.io').stateObj.controller;
  const top = async (name, h = 330) => {
    await shot(OUTDIR + '/' + name + '.png');
  };
  // setup face: nothing playing, calendar on -> chip opens presets
  c.expand(); await sleep(700);
  await top('0-dash-plain');
  c._chronoSetup = true; c._refreshDashboard(); await sleep(600);
  await top('1-dash-setup');
  c.collapse(false); await sleep(500);
  c.chrono.startTimer(5 * 60);
  await sleep(1300);
  log2('pill: ' + c.compact._label.text + ' | ' + c.compact._chronoLabel.text + ' visible=' + c.compact._chrono.visible);
  await top('2-pill-timer');
  c.expand(); await sleep(800);
  await top('3-dash-timer');
  c.chrono.startStopwatch(); c.chrono.lap();
  await sleep(1200);
  await top('4-dash-both');
  c.collapse(false); await sleep(400);
  await top('5-pill-both');
  log2('state: ' + JSON.stringify(c.state().chrono));
  c.chrono.cancelTimer(); c.chrono.resetStopwatch();
  c.chrono.startTimer(2);
  await sleep(2800);
  log2('finished: mode=' + c.mode + ' kind=' + c._current?.kind + ' drop=' + c.island.drop + ' alarm=' + c._timers.has('alarm'));
  await top('6-finished');
  c._current?.activate();
  await sleep(700);
  log2('after click: mode=' + c.mode + ' alarm=' + c._timers.has('alarm'));
  log2('dbus: ' + c.chronoAction('timer', 90) + ' ' + JSON.stringify(c.state().chrono));
}
