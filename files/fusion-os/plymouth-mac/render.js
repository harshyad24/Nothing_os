// Renders the Mac-style splash assets at 2x of 1080p (scaled down at boot).
//   gjs -m render.js <svg> <outdir>
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Rsvg from 'gi://Rsvg?version=2.0';
const [svgPath, out] = ARGV;
const S = 2;                              // supersample: assets are for 2160p, script scales
const LOGO_H = 180 * S;                   // logo height at 1080p
const BAR_W = 280 * S, BAR_H = 7 * S;
const h = Rsvg.Handle.new_from_data(GLib.file_get_contents(svgPath)[1]);
const LOGO_W = Math.round(LOGO_H * 132 / 126);
function png(w, hh, name, draw) {
    const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, hh);
    const cr = new Cairo.Context(s); draw(cr); s.writeToPNG(`${out}/${name}.png`); cr.$dispose();
}
png(LOGO_W, LOGO_H, 'logo', cr => h.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: LOGO_W, height: LOGO_H})));
function pill(cr, x, w, r, g, b, a) {
    const rad = BAR_H / 2;
    cr.newSubPath();
    cr.arc(x + rad, rad, rad, Math.PI / 2, 3 * Math.PI / 2);
    cr.arc(x + w - rad, rad, rad, -Math.PI / 2, Math.PI / 2);
    cr.closePath(); cr.setSourceRGBA(r, g, b, a); cr.fill();
}
png(BAR_W, BAR_H, 'track', cr => pill(cr, 0, BAR_W, 1, 1, 1, 0.22));
// fill pieces: left cap, 1-px middle (stretched), right cap
png(BAR_H / 2, BAR_H, 'cap-l', cr => pill(cr, 0, BAR_H * 2, 1, 1, 1, 1));
png(BAR_H / 2, BAR_H, 'cap-r', cr => pill(cr, -BAR_H * 1.5, BAR_H * 2, 1, 1, 1, 1));
png(2, BAR_H, 'mid', cr => { cr.setSourceRGBA(1, 1, 1, 1); cr.rectangle(0, 0, 2, BAR_H); cr.fill(); });
// password field + bullet
const FW = 260 * S, FH = 30 * S;
png(FW, FH, 'field', cr => {
    const r = FH / 2; cr.newSubPath();
    cr.arc(r, r, r, Math.PI / 2, 3 * Math.PI / 2); cr.arc(FW - r, r, r, -Math.PI / 2, Math.PI / 2); cr.closePath();
    cr.setSourceRGBA(1, 1, 1, 0.14); cr.fillPreserve(); cr.setSourceRGBA(1, 1, 1, 0.35); cr.setLineWidth(S); cr.stroke();
});
png(8 * S, 8 * S, 'bullet', cr => { cr.arc(4 * S, 4 * S, 3.5 * S, 0, 2 * Math.PI); cr.setSourceRGBA(1, 1, 1, 1); cr.fill(); });
print(`logo ${LOGO_W}x${LOGO_H}`);
