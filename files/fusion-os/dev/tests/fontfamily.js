import St from 'gi://St';
const CASES = {
  single: 'font-family: "Space Grotesk";',
  bare: 'font-family: monospace;',
  two_quoted: 'font-family: "Space Grotesk", "Doto";',
  quoted_bare: 'font-family: "Space Grotesk", sans-serif;',
  three: 'font-family: "NType 82", "Space Grotesk", sans-serif;',
  paren: 'font-family: "Nothing Font (5x7)";',
};
async function run() {
  for (const [k, css] of Object.entries(CASES)) {
    const l = new St.Label({ text: 'x', style: css });
    Main.uiGroup.add_child(l);
    print('CASE-START ' + k);
    await sleep(100);
    l.get_theme_node().get_font();
    print('CASE-END ' + k + ' -> ' + l.get_theme_node().get_font().get_family());
    l.destroy();
  }
}
