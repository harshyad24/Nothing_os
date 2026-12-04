// Glyph Matrix for Nothing Widgets: renders Glyph Museum designs (open JSON format,
// https://glyphmuseum.com/developers) as a round LED matrix, plus the editor dialog.
//
// Format: {"v": 1, "frames": [{"p": [0..255, ...], "d": ms}], "meta": {...}}
// "p" lists brightness for every *active* LED in reading order. Phone (3) = 25x25 grid,
// 489 LEDs in a circle; other sizes (e.g. Phone (4a) Pro 13x13, 137 LEDs) are found by
// matching the LED count to a centred circle.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

const ROWS_25 = [7, 11, 15, 17, 19, 21, 21, 23, 23, 25, 25, 25, 25, 25, 25, 25, 23, 23, 21, 21, 19, 17, 15, 11, 7];
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_FRAMES = 3000;

/* ---------- layout of the LEDs inside the square grid ---------- */
const maskCache = new Map();
export function maskFor(count) {
    if (maskCache.has(count))
        return maskCache.get(count);
    let rows = null, size = 0;
    if (count === 489) {
        rows = ROWS_25;
        size = 25;
    } else {
        // smallest centred circle with exactly `count` cells
        for (let n = 3; n <= 61 && !rows; n++) {
            const c = (n - 1) / 2;
            const d2 = [];
            for (let y = 0; y < n; y++)
                for (let x = 0; x < n; x++)
                    d2.push((x - c) ** 2 + (y - c) ** 2);
            const radii = [...new Set(d2)].sort((a, b) => a - b);
            for (const r2 of radii) {
                const inside = d2.filter(v => v <= r2 + 1e-9).length;
                if (inside === count) {
                    rows = [];
                    for (let y = 0; y < n; y++) {
                        let k = 0;
                        for (let x = 0; x < n; x++)
                            if ((x - c) ** 2 + (y - c) ** 2 <= r2 + 1e-9)
                                k++;
                        rows.push(k);
                    }
                    size = n;
                    break;
                }
                if (inside > count)
                    break;
            }
        }
        if (!rows) {
            const n = Math.round(Math.sqrt(count));
            if (n * n === count) {
                rows = Array(n).fill(n);
                size = n;
            }
        }
    }
    if (!rows)
        return null;
    const cells = [];
    rows.forEach((len, y) => {
        const start = (size - len) / 2;
        for (let i = 0; i < len; i++)
            cells.push([start + i, y]);
    });
    const m = {size, cells};
    maskCache.set(count, m);
    return m;
}

/* ---------- parsing + validation ---------- */
export function parseGlyph(text, fallbackTitle = 'Glyph') {
    if (text.length > MAX_BYTES)
        throw new Error('File is too large for a glyph (over 8 MB).');
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new Error(`Not valid JSON: ${e.message}`);
    }
    let frames = Array.isArray(data) ? data : data?.frames;
    if (!Array.isArray(frames) || !frames.length)
        throw new Error('No "frames" found. Expected Glyph Museum JSON: {"v":1,"frames":[{"p":[…]}]}.');
    if (frames.length > MAX_FRAMES)
        throw new Error(`Too many frames (${frames.length}; max ${MAX_FRAMES}).`);
    frames = frames.map((f, i) => {
        const p = Array.isArray(f) ? f : f?.p;
        if (!Array.isArray(p) || !p.length)
            throw new Error(`Frame ${i + 1} has no "p" brightness list.`);
        const d = Number(f?.d);
        return {
            p: Uint8Array.from(p, v => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))),
            d: Math.max(20, Math.min(60000, Number.isFinite(d) && d > 0 ? d : 100)),
        };
    });
    const count = frames[0].p.length;
    if (frames.some(f => f.p.length !== count))
        throw new Error('Frames have different LED counts.');
    const mask = maskFor(count);
    if (!mask)
        throw new Error(`${count} LEDs doesn't match a known Glyph Matrix (Phone (3): 489, Phone (4a) Pro: 137).`);
    // brightest LED in the whole design: dim designs are scaled up to use the full range
    let peak = 0;
    for (const f of frames)
        for (const v of f.p)
            if (v > peak)
                peak = v;
    const meta = Array.isArray(data) ? {} : data.meta ?? {};
    const title = String(meta.title || fallbackTitle).slice(0, 40);
    return {title, author: meta.author ? String(meta.author).slice(0, 60) : '', frames, mask, peak: peak || 255};
}

/* ---------- library: built-ins (read-only) + your imports ---------- */
export class GlyphLibrary {
    constructor(extDir, configDir) {
        this.builtinDir = extDir.get_child('assets').get_child('glyphs').get_path();
        this.userDir = GLib.build_filenamev([configDir, 'glyphs']);
    }

    _list(dir, builtin) {
        const out = [];
        try {
            const en = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null))) {
                const name = info.get_name();
                if (name.endsWith('.json'))
                    out.push({path: GLib.build_filenamev([dir, name]), builtin});
            }
            en.close(null);
        } catch {}
        return out;
    }

    list() {
        const items = [...this._list(this.builtinDir, true), ...this._list(this.userDir, false)];
        for (const it of items) {
            try {
                it.glyph = this.load(it.path);
                it.title = it.glyph.title;
            } catch (e) {
                it.error = e.message;
                it.title = GLib.path_get_basename(it.path);
            }
        }
        return items.sort((a, b) => (a.builtin === b.builtin ? a.title.localeCompare(b.title) : a.builtin ? 1 : -1));
    }

    load(path) {
        const [, bytes] = GLib.file_get_contents(path);
        return parseGlyph(new TextDecoder().decode(bytes), GLib.path_get_basename(path).replace(/\.json$/i, ''));
    }

    /* Validates, then stores a copy in ~/.config/nothing-widgets/glyphs. Returns the new path. */
    import(text, suggestedName) {
        const g = parseGlyph(text, suggestedName);
        GLib.mkdir_with_parents(this.userDir, 0o755);
        for (const it of this._list(this.userDir, false)) {     // same design already imported: reuse it
            try {
                if (new TextDecoder().decode(GLib.file_get_contents(it.path)[1]).trim() === text.trim())
                    return {path: it.path, glyph: g, existing: true};
            } catch {}
        }
        const base = (g.title || suggestedName || 'glyph').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'glyph';
        let path = GLib.build_filenamev([this.userDir, `${base}.json`]);
        for (let i = 2; GLib.file_test(path, GLib.FileTest.EXISTS); i++)
            path = GLib.build_filenamev([this.userDir, `${base}-${i}.json`]);
        GLib.file_set_contents(path, text);
        return {path, glyph: g};
    }

    remove(path) {
        if (!path.startsWith(this.userDir + '/'))
            return false;       // built-ins are never deleted
        try {
            Gio.File.new_for_path(path).delete(null);
            return true;
        } catch {
            return false;
        }
    }
}

/* ---------- the round LED matrix ---------- */
export const GlyphMatrix = GObject.registerClass(
class GlyphMatrix extends St.DrawingArea {
    _init(size) {
        super._init({width: size, height: size, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._glyph = null;
        this._index = 0;
        this._timer = 0;
        this.paused = false;
        this._overlay = null;          // (u, v, t) -> 0..1 or -1, drawn instead of the glyph
        this._overlayTimer = 0;
        this.connect('repaint', () => this._draw());
        this.connect('destroy', () => {
            this._stop();
            this.setOverlay(null);
        });
    }

    // Live effects (music, notifications, calls…) draw over the glyph on the full
    // 25 x 25 circle; u, v run from -1 to 1 across it, t is seconds since the effect began.
    setOverlay(fn) {
        this._overlay = fn;
        this._overlayStart = GLib.get_monotonic_time();
        if (fn && !this._overlayTimer) {
            this._overlayTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
                this.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!fn && this._overlayTimer) {
            GLib.source_remove(this._overlayTimer);
            this._overlayTimer = 0;
        }
        this.queue_repaint();
    }

    setGlyph(g) {
        this._stop();
        this._glyph = g;
        this._index = 0;
        this.queue_repaint();
        this._schedule();
    }

    setPaused(p) {
        this.paused = p;
        this._stop();
        this._schedule();
    }

    _stop() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _schedule() {
        const g = this._glyph;
        if (!g || g.frames.length < 2 || this.paused)
            return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, g.frames[this._index].d, () => {
            this._timer = 0;
            this._index = (this._index + 1) % g.frames.length;
            this.queue_repaint();
            this._schedule();
            return GLib.SOURCE_REMOVE;
        });
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        let g = this._glyph;
        let mask = g?.mask ?? maskFor(489);
        let frame = g?.frames[this._index]?.p;
        if (this._overlay) {
            mask = maskFor(489);
            const t = (GLib.get_monotonic_time() - this._overlayStart) / 1e6;
            const c = (mask.size - 1) / 2;
            frame = mask.cells.map(([x, y]) => {
                const v = this._overlay((x - c) / c, (y - c) / c, t);
                return v < 0 ? 0 : Math.round(255 * Math.min(1, v));
            });
            g = null;
        }
        const fg = this.get_theme_node().get_foreground_color();
        const [R, G, B] = [fg.red / 255, fg.green / 255, fg.blue / 255];
        const cell = Math.min(w, h) / mask.size;
        const ox = (w - cell * mask.size) / 2, oy = (h - cell * mask.size) / 2;
        const rOn = cell * 0.40, rOff = cell * 0.22;
        // light card (dark dots): the eye needs a stronger floor than for glowing white dots
        const light = (R + G + B) / 3 < 0.5;
        const floor = light ? 0.16 : 0.12;
        const peak = g?.peak ?? 255;
        mask.cells.forEach(([x, y], i) => {
            const raw = frame ? frame[i] : 0;
            const cx = ox + (x + 0.5) * cell, cy = oy + (y + 0.5) * cell;
            if (raw > 2) {
                // LEDs look brighter than their duty cycle: perceptual curve, scaled to the design's peak
                const v = Math.pow(Math.min(1, raw / peak), 0.75);
                cr.setSourceRGBA(R, G, B, floor + (1 - floor) * v);
                cr.arc(cx, cy, rOn * (0.82 + 0.18 * v), 0, 2 * Math.PI);
            } else {
                cr.setSourceRGBA(R, G, B, light ? 0.07 : 0.09);      // unlit LED, like the real matrix
                cr.arc(cx, cy, rOff, 0, 2 * Math.PI);
            }
            cr.fill();
        });
        cr.$dispose();
    }
});

/* ---------- editor ---------- */
export const GlyphEditorDialog = GObject.registerClass(
class GlyphEditorDialog extends ModalDialog.ModalDialog {
    _init(library, currentPath, onChoose) {
        super._init({styleClass: 'nw-glyph-dialog', destroyOnClose: true});
        this._lib = library;
        this._onChoose = onChoose;
        this._selected = currentPath;

        const box = new St.BoxLayout({style_class: 'nw-glyph-editor', x_expand: true});
        this.contentLayout.add_child(box);

        // left: live preview in the same round card as the widget
        const left = new St.BoxLayout({vertical: true, style_class: 'nw-glyph-left'});
        const disc = new St.Widget({style_class: 'nw-glyph-preview', layout_manager: new Clutter.BinLayout(), width: 230, height: 230});
        this._preview = new GlyphMatrix(196);
        disc.add_child(this._preview);
        left.add_child(disc);
        this._info = new St.Label({style_class: 'nw-glyph-info', x_align: Clutter.ActorAlign.CENTER});
        this._info.clutter_text.line_wrap = true;
        left.add_child(this._info);
        box.add_child(left);

        // right: library + import
        const right = new St.BoxLayout({vertical: true, style_class: 'nw-glyph-right', x_expand: true});
        right.add_child(new St.Label({text: 'GLYPHS', style_class: 'nw-glyph-heading'}));
        this._listBox = new St.BoxLayout({vertical: true, style_class: 'nw-glyph-list'});
        const scroll = new St.ScrollView({style_class: 'nw-glyph-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, child: this._listBox});
        right.add_child(scroll);

        right.add_child(new St.Label({text: 'ADD GLYPH MUSEUM JSON', style_class: 'nw-glyph-heading'}));
        const browse = new St.Button({label: 'Browse for a .json file…', style_class: 'nw-glyph-btn', x_align: Clutter.ActorAlign.START});
        browse.connect('clicked', () => this._browse());
        right.add_child(browse);
        this._entry = new St.Entry({style_class: 'nw-glyph-entry', hint_text: 'or paste the JSON here  ({"v":1,"frames":[…]})',
            can_focus: true, x_expand: true});
        this._entry.clutter_text.single_line_mode = false;
        this._entry.clutter_text.line_wrap = true;
        this._entry.clutter_text.line_wrap_mode = 2;     // WORD_CHAR
        const entryScroll = new St.ScrollView({style_class: 'nw-glyph-entry-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, child: new St.BoxLayout({vertical: true, x_expand: true})});
        entryScroll.child.add_child(this._entry);
        right.add_child(entryScroll);
        const add = new St.Button({label: 'Add pasted JSON', style_class: 'nw-glyph-btn', x_align: Clutter.ActorAlign.START});
        add.connect('clicked', () => this._addText(this._entry.get_text(), 'Pasted glyph'));
        right.add_child(add);
        this._status = new St.Label({style_class: 'nw-glyph-status'});
        this._status.clutter_text.line_wrap = true;
        right.add_child(this._status);
        box.add_child(right);

        this.setButtons([
            {label: 'Cancel', action: () => this.close(), key: Clutter.KEY_Escape},
            {label: 'Use Glyph', action: () => this._use(), default: true},
        ]);
        this._refresh();
    }

    _refresh() {
        this._items = this._lib.list();
        this._listBox.destroy_all_children();
        if (!this._items.some(i => i.path === this._selected))
            this._selected = this._items.find(i => !i.error)?.path ?? null;
        for (const it of this._items) {
            const row = new St.BoxLayout({style_class: 'nw-glyph-row', x_expand: true});
            const btn = new St.Button({style_class: 'nw-glyph-item' + (it.path === this._selected ? ' selected' : ''),
                x_expand: true, reactive: !it.error, can_focus: true});
            const lbl = new St.BoxLayout({vertical: true, x_expand: true});
            lbl.add_child(new St.Label({text: it.title, style_class: 'nw-glyph-title', x_align: Clutter.ActorAlign.START}));
            const sub = it.error ? it.error
                : `${it.builtin ? 'Built-in' : 'Imported'} · ${it.glyph.frames.length > 1 ? `${it.glyph.frames.length} frames` : 'still'}` +
                  `${it.glyph.mask.size !== 25 ? ` · ${it.glyph.mask.size}×${it.glyph.mask.size}` : ''}`;
            lbl.add_child(new St.Label({text: sub, style_class: 'nw-glyph-sub', x_align: Clutter.ActorAlign.START}));
            btn.set_child(lbl);
            btn.connect('clicked', () => {
                this._selected = it.path;
                this._refresh();
            });
            row.add_child(btn);
            if (!it.builtin) {
                const del = new St.Button({style_class: 'nw-glyph-del', child: new St.Icon({icon_name: 'user-trash-symbolic', icon_size: 14}),
                    y_align: Clutter.ActorAlign.CENTER, can_focus: true});
                del.connect('clicked', () => {
                    this._lib.remove(it.path);
                    this._setStatus(`Removed ${it.title}.`);
                    this._refresh();
                });
                row.add_child(del);
            }
            this._listBox.add_child(row);
        }
        const cur = this._items.find(i => i.path === this._selected);
        this._preview.setGlyph(cur?.glyph ?? null);
        this._info.text = cur?.glyph
            ? `${cur.title}${cur.glyph.author ? `\nby ${cur.glyph.author}` : ''}` : 'No glyph';
    }

    _setStatus(text, error = false) {
        this._status.text = text;
        this._status.style_class = error ? 'nw-glyph-status error' : 'nw-glyph-status';
    }

    _addText(text, name) {
        if (!text.trim()) {
            this._setStatus('Paste Glyph Museum JSON first.', true);
            return;
        }
        try {
            const {path, glyph, existing} = this._lib.import(text.trim(), name);
            this._selected = path;
            this._entry.set_text('');
            this._setStatus(existing ? `"${glyph.title}" is already in your glyphs: selected it.`
                : `Added "${glyph.title}" (${glyph.frames.length} frame${glyph.frames.length > 1 ? 's' : ''}).`);
            this._refresh();
        } catch (e) {
            this._setStatus(e.message, true);
        }
    }

    _browse() {
        let proc;
        try {
            proc = Gio.Subprocess.new(['zenity', '--file-selection', '--title=Choose a Glyph Museum JSON',
                '--file-filter=Glyph JSON | *.json *.JSON', '--file-filter=All files | *'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._setStatus(`Could not open the file picker: ${e.message}`, true);
            return;
        }
        // the picker is a normal window: step the modal dialog aside while it is open
        this._setStatus('Choose a file in the file picker…');
        this.popModal?.();
        this.hide();
        proc.communicate_utf8_async(null, null, (p, res) => {
            let path = '';
            try {
                [, path] = p.communicate_utf8_finish(res);
            } catch {}
            this.show();
            this.pushModal?.();
            path = (path ?? '').trim();
            if (!path) {
                this._setStatus('');
                return;
            }
            try {
                const [, bytes] = GLib.file_get_contents(path);
                this._addText(new TextDecoder().decode(bytes), GLib.path_get_basename(path).replace(/\.json$/i, ''));
            } catch (e) {
                this._setStatus(`Could not read ${GLib.path_get_basename(path)}: ${e.message}`, true);
            }
        });
    }

    _use() {
        const cur = this._items.find(i => i.path === this._selected && i.glyph);
        if (cur)
            this._onChoose(cur.path, cur.glyph);
        this.close();
    }
});
