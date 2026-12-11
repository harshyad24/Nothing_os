async function run() {
  Main.overview.hide();
  await sleep(1500);
  const c = Main.extensionManager.lookup('cartouche@dabane-ghassan.github.io').stateObj.controller;
  c.chrono.startTimer(25 * 60);
  c.chrono.startStopwatch();
  c.expand(); await sleep(600);
  // pretend something is playing: the slim row under player + calendar
  c._settings.set_boolean('media', true);
  c.dashboard.layout({player: true, calendar: true, footer: true, chrono: true, setup: false});
  c.dashboard.media._title.text = 'Song title'; c.dashboard.media._artist.text = 'Artist';
  c.island.refit(); await sleep(1500);
  await shot(OUTDIR + '/slim.png');
  c.dashboard.layout({player: true, calendar: true, footer: true, chrono: true, setup: true});
  c.island.refit(); await sleep(800);
  await shot(OUTDIR + '/slim-setup.png');
}
