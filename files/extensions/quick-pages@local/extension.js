// Quick Settings Pages: the toggle tiles are shown ROWS_PER_PAGE rows at a time,
// with page dots underneath. Scroll over the tiles or click a dot to switch.
// Works by swapping GNOME's QuickSettingsLayout for a subclass that only lays
// out the rows of the current page; everything else (sliders, the system row,
// toggle menus) behaves exactly as before.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const ROWS_PER_PAGE = 3;
const SWIPE_DISTANCE = 40;       // px of mouse drag that turns a page
const SCROLL_STEP = 0.9;          // smooth-scroll distance that turns a page (one wheel notch = 1.0)
let PagedLayout = null;           // registered once per shell session
let Spacer = null;

// invisible row filler so short pages keep the panel height (like Windows)
function spacerClass() {
    Spacer ??= GObject.registerClass(class QuickPagesSpacer extends Clutter.Actor {
        vfunc_get_preferred_height(_w) {
            const h = this.rowHeight ?? 0;
            return [h, h];
        }
        vfunc_get_preferred_width(_h) {
            return [0, 0];
        }
    });
    return Spacer;
}

function pagedLayoutClass(Base) {
    if (PagedLayout)
        return PagedLayout;
    PagedLayout = GObject.registerClass(class QuickPagesLayout extends Base {
        _init(overlay, params) {
            super._init(overlay, params);
            this.page = 0;
            this.pages = 1;
            this.pageTiles = [];
            this.offTiles = [];
            this.pager = null;
            this.spacers = [];
            this.onLayout = null;
        }

        _isTileRow(container, row) {
            return row.length > 0 && row.every(c => c !== this.pager && !this.spacers.includes(c) && this._getColSpan(container, c) === 1);
        }

        _getRows(container) {
            const rows = super._getRows(container)
                .map(r => r.filter(c => c !== this.pager && !this.spacers.includes(c))).filter(r => r.length);
            const first = rows.findIndex(r => this._isTileRow(container, r));
            if (first < 0) {
                this.pages = 1; this.pageTiles = []; this.offTiles = [];
                return rows;
            }
            let last = first;
            while (last + 1 < rows.length && this._isTileRow(container, rows[last + 1]))
                last++;
            const tileRows = rows.slice(first, last + 1);
            this.pages = Math.ceil(tileRows.length / ROWS_PER_PAGE);
            this.page = Math.min(this.page, this.pages - 1);
            const shown = tileRows.slice(this.page * ROWS_PER_PAGE, (this.page + 1) * ROWS_PER_PAGE);
            this.pageTiles = shown.flat();
            this.offTiles = tileRows.filter(r => !shown.includes(r)).flat();
            const out = [...rows.slice(0, first), ...shown];
            this.usedSpacers = [];
            if (this.pages > 1) {
                const rowH = Math.max(...tileRows[0].map(c => c.get_preferred_height(-1)[1]));
                for (let i = shown.length; i < ROWS_PER_PAGE && i - shown.length < this.spacers.length; i++) {
                    const sp = this.spacers[i - shown.length];
                    sp.rowHeight = rowH;
                    this.usedSpacers.push(sp);
                    out.push([sp]);
                }
            }
            if (this.pages > 1 && this.pager)
                out.push([this.pager]);
            return out.concat(rows.slice(last + 1));
        }

        vfunc_allocate(container, box) {
            super.vfunc_allocate(container, box);
            // rows that are not on this page get an empty box so they neither draw nor take clicks
            const zero = new Clutter.ActorBox();
            zero.set_origin(box.x1, box.y1);
            zero.set_size(0, 0);
            for (const c of this.offTiles) {
                // hide it in this same pass: squeezed into the corner, a tile (a switched-on
                // one is white, or black in the light theme) would otherwise show for one
                // frame as a line over the battery percentage, until _sync() runs
                if (c.opacity !== 0 || c.get_transition?.('opacity')) {
                    c.remove_transition?.('opacity');
                    c.remove_transition?.('translation-y');
                    c.translation_y = 0;
                    c.opacity = 0;
                }
                c.allocate(zero);
            }
            if (this.pager && this.pages <= 1)
                this.pager.allocate(zero);
            for (const sp of this.spacers)
                if (!this.usedSpacers?.includes(sp))
                    sp.allocate(zero);
            this.onLayout?.();
        }
    });
    return PagedLayout;
}

export default class QuickPages extends Extension {
    enable() {
        this._qs = Main.panel.statusArea.quickSettings;
        this._menu = this._qs.menu;
        this._grid = this._menu._grid;
        this._orig = this._grid.layout_manager;
        const Cls = pagedLayoutClass(this._orig.constructor);

        const spans = this._spans(this._orig);
        this._layout = new Cls(this._orig._overlay, {nColumns: this._orig.nColumns});
        this._layout.row_spacing = this._orig.row_spacing;
        this._layout.column_spacing = this._orig.column_spacing;

        this._pager = new St.BoxLayout({style_class: 'qp-pager', x_align: Clutter.ActorAlign.CENTER, reactive: true});
        this._layout.pager = this._pager;
        this._grid.add_child(this._pager);
        spans.set(this._pager, this._orig.nColumns);
        const Sp = spacerClass();
        this._spacers = Array.from({length: ROWS_PER_PAGE - 1}, () => new Sp());
        for (const sp of this._spacers) {
            this._grid.add_child(sp);
            spans.set(sp, this._orig.nColumns);
        }
        this._layout.spacers = this._spacers;

        this._grid.layout_manager = this._layout;
        for (const [child, span] of spans)
            this._layout.child_set_property(this._grid, child, 'column-span', span);

        this._shownDots = -1; this._shownPage = -1; this._off = new Set();
        this._layout.onLayout = () => this._queueSync();

        this._scrollAcc = 0;
        // catch wheel/touchpad scrolls on the way down (captured), so no tile can swallow them;
        // sliders and toggle menus keep their own scrolling
        this._scrollId = this._menu.actor.connect('captured-event', (_a, ev) => {
            if (ev.type() !== Clutter.EventType.SCROLL || !this._overTiles(ev))
                return Clutter.EVENT_PROPAGATE;
            return this._onScroll(ev);
        });
        // mouse drag (press + move up/down or left/right over the tiles) swipes pages.
        // Tiles grab the pointer while pressed, so each tile is watched as well.
        this._tileIds = new Map();
        for (const c of this._grid)
            this._watch(c);
        this._addedId = this._grid.connect('child-added', (_g, c) => this._watch(c));
        this._dragId = this._menu.actor.connect('captured-event', (_a, ev) => this._onDrag(null, ev));
        this._openId = this._menu.connect('open-state-changed', (_m, open) => {
            if (open && this._layout.page !== 0)
                this._setPage(0, false);
        });
        this._layout.layout_changed();
    }

    disable() {
        this._menu.actor.disconnect(this._scrollId);
        this._menu.actor.disconnect(this._dragId);
        this._grid.disconnect(this._addedId);
        for (const [c, id] of this._tileIds)
            c.disconnect(id);
        this._tileIds = null;
        this._menu.disconnect(this._openId);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        const spans = this._spans(this._layout);
        spans.delete(this._pager);
        this._layout.onLayout = null;
        this._layout.pager = null;
        this._layout.spacers = [];
        this._pager.destroy();
        for (const sp of this._spacers) {
            spans.delete(sp);
            sp.destroy();
        }
        this._spacers = null;
        const [rs, cs] = [this._layout.row_spacing, this._layout.column_spacing];
        this._grid.layout_manager = this._orig;
        this._orig.row_spacing = rs;          // the theme's spacing (the original was set before styling)
        this._orig.column_spacing = cs;
        for (const [child, span] of spans) {
            this._orig.child_set_property(this._grid, child, 'column-span', span);
            child.remove_transition?.('opacity');
            child.opacity = 255;
            child.translation_y = 0;
            child.translation_x = 0;
            if (this._off.has(child))
                child.can_focus = true;
        }
        this._qs = this._menu = this._grid = this._orig = this._layout = this._pager = null;
        this._off = null;
    }

    _spans(layout) {
        const m = new Map();
        for (const child of this._grid) {
            if (child === this._orig._overlay)
                continue;
            m.set(child, layout.get_child_meta(this._grid, child).column_span);
        }
        return m;
    }

    _queueSync() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._sync();
            return false;
        });
    }

    _sync() {
        const L = this._layout;
        if (!L)
            return;
        // keyboard focus skips tiles on other pages
        const off = new Set(L.offTiles);
        // tiles coming onto the page: fade in, sliding from the scroll direction (this runs
        // after the layout, so these really are the new page's tiles)
        const dir = this._animDir ?? 0;
        this._animDir = 0;
        for (const c of this._off) {
            if (off.has(c))
                continue;
            c.can_focus = true;
            c.remove_transition?.('opacity');
            if (dir) {
                c.opacity = 0;
                c.translation_y = 14 * dir;
                c.translation_x = 0;
                c.ease({opacity: 255, translation_y: 0, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            } else {
                c.opacity = 255;
            }
        }
        for (const c of off)
            if (!this._off.has(c)) { c.can_focus = false; c.opacity = 0; }
        this._off = off;

        if (L.pages !== this._shownDots || L.page !== this._shownPage) {
            this._pager.destroy_all_children();
            for (let i = 0; i < L.pages; i++) {
                const dot = new St.Button({
                    style_class: 'qp-dot' + (i === L.page ? ' qp-dot-active' : ''),
                    can_focus: true,
                    accessible_name: `Page ${i + 1} of ${L.pages}`,
                });
                dot.connect('clicked', () => this._setPage(i, true));
                this._pager.add_child(dot);
            }
            this._shownDots = L.pages;
            this._shownPage = L.page;
        }
    }

    _setPage(n, animate) {
        const L = this._layout;
        n = Math.max(0, Math.min(n, L.pages - 1));
        if (n === L.page)
            return;
        const dir = n > L.page ? 1 : -1;
        this._menu._activeMenu?.close(false);
        L.page = n;
        this._animDir = animate ? dir : 0;     // _sync() animates the new tiles after the layout
        L.layout_changed();
    }

    _watch(c) {
        if (this._tileIds.has(c) || !(c instanceof St.Button))
            return;
        this._tileIds.set(c, c.connect('captured-event', (_a, ev) => this._onDrag(c, ev)));
        c.connect('destroy', () => this._tileIds?.delete(c));
    }

    _onDrag(tile, ev) {
        const T = Clutter.EventType, L = this._layout;
        const type = ev.type();
        if (type !== T.BUTTON_PRESS && type !== T.MOTION && type !== T.BUTTON_RELEASE)
            return Clutter.EVENT_PROPAGATE;
        // the same event can pass the menu and the tile: handle it once
        const key = `${type}:${ev.get_time_us?.() ?? ev.get_time()}`;
        if (key === this._lastKey)
            return this._lastResult;
        this._lastKey = key;
        const res = this._dragStep(ev, type, T, L);
        this._lastResult = res;
        return res;
    }

    _dragStep(ev, type, T, L) {
        const [x, y] = ev.get_coords();
        if (type === T.BUTTON_PRESS) {
            this._drag = ev.get_button() === 1 && L.pages > 1 && this._overTiles(ev)
                ? {x, y, started: false, tiles: [...L.pageTiles]} : null;
            return Clutter.EVENT_PROPAGATE;
        }
        const d = this._drag;
        if (!d)
            return Clutter.EVENT_PROPAGATE;
        const dx = x - d.x, dy = y - d.y;
        const vertical = Math.abs(dy) >= Math.abs(dx);
        if (type === T.MOTION) {
            if (!d.started && Math.max(Math.abs(dx), Math.abs(dy)) < 16)
                return Clutter.EVENT_PROPAGATE;
            d.started = true;
            const off = Math.max(-40, Math.min(40, (vertical ? dy : dx) * 0.35));
            for (const c of d.tiles) {
                c.translation_y = vertical ? off : 0;
                c.translation_x = vertical ? 0 : off;
                c.opacity = 255 - Math.min(120, Math.abs(off) * 3);
            }
            return Clutter.EVENT_STOP;
        }
        // release
        this._drag = null;
        if (!d.started)
            return Clutter.EVENT_PROPAGATE;
        for (const c of d.tiles) {
            c.fake_release?.();
            c.ease({translation_x: 0, translation_y: 0, opacity: 255, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
        const dist = vertical ? dy : dx;
        if (Math.abs(dist) > SWIPE_DISTANCE)
            this._setPage(L.page + (dist < 0 ? 1 : -1), true);
        return Clutter.EVENT_STOP;
    }

    // true when the pointer is anywhere in the tile area of the panel: on a tile,
    // in the gaps between tiles, on the padding rows or on the page dots
    _overTiles(ev) {
        const L = this._layout;
        const parts = [...L.pageTiles, ...(L.usedSpacers ?? []), this._pager].filter(a => a?.mapped && a.width > 0);
        if (!parts.length)
            return false;
        const [x, y] = ev.get_coords();
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const a of parts) {
            const [ax, ay] = a.get_transformed_position();
            const [aw, ah] = a.get_transformed_size();
            x1 = Math.min(x1, ax); y1 = Math.min(y1, ay);
            x2 = Math.max(x2, ax + aw); y2 = Math.max(y2, ay + ah);
        }
        // reach out to the panel edges left and right so the side margins count too
        const [gx] = this._grid.get_transformed_position();
        const [gw] = this._grid.get_transformed_size();
        x1 = Math.min(x1, gx - 16); x2 = Math.max(x2, gx + gw + 16);
        return x >= x1 && x <= x2 && y >= y1 - 6 && y <= y2 + 6;
    }

    _onScroll(ev) {
        const L = this._layout;
        if (L.pages <= 1)
            return Clutter.EVENT_PROPAGATE;
        const dirn = ev.get_scroll_direction();
        let step = 0;
        if (dirn === Clutter.ScrollDirection.DOWN || dirn === Clutter.ScrollDirection.RIGHT) step = 1;
        else if (dirn === Clutter.ScrollDirection.UP || dirn === Clutter.ScrollDirection.LEFT) step = -1;
        else if (dirn === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = ev.get_scroll_delta();
            const d = Math.abs(dy) > Math.abs(dx) ? dy : dx;
            if (Math.sign(d) !== Math.sign(this._scrollAcc))
                this._scrollAcc = 0;          // direction changed: start over
            this._scrollAcc += d;
            if (Math.abs(this._scrollAcc) >= SCROLL_STEP && GLib.get_monotonic_time() - (this._lastTurn ?? 0) > 350000) {
                this._lastTurn = GLib.get_monotonic_time();
                step = Math.sign(this._scrollAcc);
                this._scrollAcc = 0;
            }
        }
        if (step && dirn !== Clutter.ScrollDirection.SMOOTH) {
            // a real wheel sends both a discrete and a smooth event: let only one turn the page
            if (GLib.get_monotonic_time() - (this._lastTurn ?? 0) < 350000)
                return Clutter.EVENT_STOP;
            this._lastTurn = GLib.get_monotonic_time();
        }
        if (step)
            this._setPage(L.page + step, true);
        return Clutter.EVENT_STOP;
    }
}
