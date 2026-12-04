// Helper for gen_assets.py: renders the parts that need librsvg / Pango
// (official logo + typography) and writes PNGs and metrics.
//   gjs -m render_vector.js <outdir> <K>
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Rsvg from 'gi://Rsvg?version=2.0';

const [outDir, kStr] = ARGV;
const K = Number(kStr);
const FONT = 'Ubuntu';
const LOGO_SVG = '/usr/share/icons/Yaru/scalable/places/distributor-logo-symbolic.svg';
const metrics = {};

// --- official logo, white, 64 px per SVG unit (1024 x 1024) ---
const svg = new TextDecoder().decode(GLib.file_get_contents(LOGO_SVG)[1]).replaceAll('#808080', '#ffffff');
const handle = Rsvg.Handle.new_from_data(new TextEncoder().encode(svg));
{
    const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1024, 1024);
    const cr = new Cairo.Context(s);
    const vp = new Rsvg.Rectangle({x: 0, y: 0, width: 1024, height: 1024});
    handle.render_document(cr, vp);
    s.writeToPNG(`${outDir}/_logo-hi.png`);
    cr.$dispose();
}

function layoutFor(cr, text, sizeUnits, weight, spacingUnits) {
    const layout = PangoCairo.create_layout(cr);
    const fd = Pango.FontDescription.from_string(FONT);
    fd.set_weight(weight);
    fd.set_absolute_size(sizeUnits * K * Pango.SCALE);
    layout.set_font_description(fd);
    const attrs = new Pango.AttrList();
    attrs.insert(Pango.attr_letter_spacing_new(Math.round(spacingUnits * K * Pango.SCALE)));
    layout.set_attributes(attrs);
    layout.set_text(text, -1);
    return layout;
}

const probe = new Cairo.ImageSurface(Cairo.Format.ARGB32, 8, 8);
const pcr = new Cairo.Context(probe);

// --- brand, one image per character (typewriter) ---
const BRAND = 'FUSION_OS';
{
    const layout = layoutFor(pcr, BRAND, 34, Pango.Weight.LIGHT, 16);
    const [, logical] = layout.get_pixel_extents();
    const chars = [];
    for (let i = 0; i < BRAND.length; i++) {
        const pos = layout.index_to_pos(i);
        const x = pos.x / Pango.SCALE;
        const cellW = pos.width / Pango.SCALE;               // glyph + its letter-spacing
        const w = Math.ceil(cellW) + 6;
        const h = logical.height + 4;
        const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h);
        const cr = new Cairo.Context(s);
        cr.translate(-x + 2, 2);
        cr.setSourceRGBA(1, 1, 1, 1);
        PangoCairo.show_layout(cr, layout);
        s.writeToPNG(`${outDir}/char-${String(i).padStart(2, '0')}.png`);
        cr.$dispose();
        chars.push({x: x - 2, w: cellW});
    }
    metrics.brand = {
        chars,
        width: logical.width,
        baseline: layout.get_baseline() / Pango.SCALE + 2,
        y: 660,
    };
}

// --- status lines (11 units, spacing 5, #8a8a8a) ---
const STATUS = {
    initialising: 'INITIALISING',
    ready: 'READY',
    shutdown: 'SHUTTING DOWN',
    reboot: 'RESTARTING',
    updates: 'INSTALLING UPDATES',
    upgrade: 'UPGRADING SYSTEM',
    firmware: 'UPDATING FIRMWARE',
    reset: 'RESETTING SYSTEM',
    resume: 'RESUMING',
};
metrics.status = {};
for (const [key, text] of Object.entries(STATUS)) {
    const layout = layoutFor(pcr, text, 11, Pango.Weight.NORMAL, 5);
    const [, lg] = layout.get_pixel_extents();
    const w = Math.ceil(lg.width) + 4;           // full width; the script centres without the trailing spacing
    const h = lg.height + 4;
    const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h);
    const cr = new Cairo.Context(s);
    cr.translate(2, 2);
    cr.setSourceRGBA(0x8a / 255, 0x8a / 255, 0x8a / 255, 1);
    PangoCairo.show_layout(cr, layout);
    s.writeToPNG(`${outDir}/status-${key}.png`);
    cr.$dispose();
    metrics.status[key] = {baseline: layout.get_baseline() / Pango.SCALE + 2};
}

GLib.file_set_contents(`${outDir}/_text.json`, JSON.stringify(metrics));
print('vector ok');
