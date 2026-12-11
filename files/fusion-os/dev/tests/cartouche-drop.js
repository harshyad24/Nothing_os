import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
async function run() {
  Main.overview.hide();
  await sleep(1500);
  const c = Main.extensionManager.lookup('cartouche@dabane-ghassan.github.io').stateObj.controller;
  log2('placed: ' + JSON.stringify({gap: c._placed?.gap, scale: c._placed?.scale, drop: c._dropPx(), panel: Main.layoutManager.panelBox.get_allocation_box().y2}));
  await shot(OUTDIR + '/0-rest.png');
  const src = new MessageTray.Source({title: 'Test', icon: new Gio.ThemedIcon({name: 'dialog-information-symbolic'})});
  Main.messageTray.add(src);
  src.addNotification(new MessageTray.Notification({source: src, title: 'Message from Alex', body: 'Are we still on for tonight?'}));
  await sleep(900);
  log2('notification: mode=' + c.mode + ' drop=' + c.island.drop + ' ty=' + c.island.translation_y);
  await shot(OUTDIR + '/1-notification.png');
  c.dismiss();
  await sleep(900);
  c._activity('bluetooth', 'bt:test', {lead: {icon: 'input-gaming-symbolic', tint: '#0a84ff'}, title: 'DualSense Wireless Controller', subtitle: 'Connected', trail: {text: '75%'}});
  await sleep(900);
  log2('bluetooth: mode=' + c.mode + ' drop=' + c.island.drop + ' ty=' + c.island.translation_y);
  await shot(OUTDIR + '/2-bluetooth.png');
  c.dismiss();
  await sleep(900);
  log2('after: mode=' + c.mode + ' drop=' + c.island.drop + ' ty=' + c.island.translation_y);
  await shot(OUTDIR + '/3-back.png');
}
