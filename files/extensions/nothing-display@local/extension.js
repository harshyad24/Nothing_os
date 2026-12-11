// Nothing Display — Windows-style "Project" for GNOME Shell.
//   Quick Settings tile (like Wi-Fi / Bluetooth) + Super+P switcher.
//   Modes: PC screen only · Duplicate · Extend · Second screen only.
//   Picks each screen's native resolution at its highest refresh rate,
//   remembers position / main display, and fades between configurations.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS = 'org.gnome.Mutter.DisplayConfig';
const PATH = '/org/gnome/Mutter/DisplayConfig';
const METHOD_PERSISTENT = 2;
const RED = [0xD7 / 255, 0x19 / 255, 0x21 / 255];

const MODES = [
    {id: 'builtin', label: 'PC screen only'},
    {id: 'duplicate', label: 'Duplicate'},
    {id: 'extend', label: 'Extend'},
    {id: 'external', label: 'Second screen only'},
];
const MODE_LABEL = Object.fromEntries(MODES.map(m => [m.id, m.label]));

const CONFIG_PATH = GLib.build_filenamev([GLib.get_user_config_dir(), 'nothing-widgets', 'display.json']);
const DEFAULTS = {lastMulti: 'extend', position: 'right', primary: 'builtin'};

const fmtRate = r => `${Math.round(r)} Hz`;
const fmtRes = m => `${m.w}×${m.h}`;

/* ------------------------------------------------------------------ */
/* Pictograms (drawn, so they follow light/dark text colour)           */
/* ------------------------------------------------------------------ */

const Pictogram = GObject.registerClass(
class Pictogram extends St.DrawingArea {
    _init(mode, width, height) {
        super._init({width, height, y_align: Clutter.ActorAlign.CENTER});
        this._mode = mode;
        this.active = false;
        this.connect('repaint', () => this._draw());
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const c = this.get_theme_node().get_foreground_color();
        const fg = [c.red / 255, c.green / 255, c.blue / 255];
        const accent = this.active ? RED : fg;
        const lw = Math.max(1.5, h / 14);
        const gap = w * 0.08;
        const sw = (w - gap - lw * 2) / 2, sh = h * 0.72;
        const y = (h - sh) / 2;
        const ax = lw, bx = lw + sw + gap;
        const rr = Math.min(sw, sh) * 0.14;

        const rect = (x, yy, ww, hh) => {
            cr.newSubPath();
            cr.arc(x + ww - rr, yy + rr, rr, -Math.PI / 2, 0);
            cr.arc(x + ww - rr, yy + hh - rr, rr, 0, Math.PI / 2);
            cr.arc(x + rr, yy + hh - rr, rr, Math.PI / 2, Math.PI);
            cr.arc(x + rr, yy + rr, rr, Math.PI, 1.5 * Math.PI);
            cr.closePath();
        };
        const screen = (x, on, color) => {
            rect(x, y, sw, sh);
            cr.setLineWidth(lw);
            if (on) {
                cr.setSourceRGBA(...color, 0.9);
                cr.fillPreserve();
                cr.setSourceRGBA(...color, 1);
                cr.stroke();
            } else {
                cr.setSourceRGBA(...fg, 0.35);
                cr.setDash([lw * 1.6, lw * 1.6], 0);
                cr.stroke();
                cr.setDash([], 0);
            }
        };
        const digit = (x, txt) => {
            cr.setSourceRGBA(this.active ? 1 : 0, this.active ? 1 : 0, this.active ? 1 : 0, 1);
            if (!this.active) {
                // dark digit on light fg, light digit on dark fg
                const lum = fg[0] * 0.3 + fg[1] * 0.59 + fg[2] * 0.11;
                const v = lum > 0.5 ? 0 : 1;
                cr.setSourceRGBA(v, v, v, 1);
            }
            cr.selectFontFace('Sans', 0, 1);
            cr.setFontSize(sh * 0.55);
            const ext = cr.textExtents(txt);
            cr.moveTo(x + (sw - ext.width) / 2 - ext.xBearing, y + (sh - ext.height) / 2 - ext.yBearing);
            cr.showText(txt);
        };

        switch (this._mode) {
        case 'builtin':
            screen(ax, true, accent); digit(ax, '1');
            screen(bx, false);
            break;
        case 'external':
            screen(ax, false);
            screen(bx, true, accent); digit(bx, '2');
            break;
        case 'duplicate':
            screen(ax, true, accent); digit(ax, '1');
            screen(bx, true, accent); digit(bx, '1');
            break;
        case 'extend': {
            screen(ax, true, accent); digit(ax, '1');
            screen(bx, true, accent); digit(bx, '2');
            // bridge showing one continuous desktop
            cr.setSourceRGBA(...accent, 1);
            cr.rectangle(ax + sw - lw, y + sh * 0.42, gap + lw * 2, sh * 0.16);
            cr.fill();
            break;
        }
        }
        cr.$dispose();
    }
});

/* ------------------------------------------------------------------ */
/* Display controller (Mutter DisplayConfig over D-Bus, async only)    */
/* ------------------------------------------------------------------ */

class DisplayController {
    constructor() {
        this.state = null;
        this.listeners = new Set();
        this.config = {...DEFAULTS, ...this._loadConfig()};
        this._mm = global.backend.get_monitor_manager();
        this._mmId = this._mm.connect('monitors-changed', () => this.refresh());
        this._lidFd = -1;
        this._lidWanted = false;
        this.refresh();
    }

    destroy() {
        this._mm.disconnect(this._mmId);
        this._lidWanted = false;
        this._releaseLid();
        this._clearFade(true);
        if (this._confirmId) {
            global.window_manager.disconnect(this._confirmId);
            this._confirmId = 0;
        }
        this._unblockShellConfirm();
        if (this._confirmTimeout)
            GLib.source_remove(this._confirmTimeout);
        this.listeners.clear();
    }

    _loadConfig() {
        try {
            return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(CONFIG_PATH)[1]));
        } catch (e) {
            return {};
        }
    }

    _saveConfig() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(CONFIG_PATH), 0o755);
            GLib.file_set_contents(CONFIG_PATH, JSON.stringify(this.config, null, 2));
        } catch (e) {
            logError(e, 'nothing-display: saving config');
        }
    }

    _call(method, params, replyType, cb) {
        Gio.DBus.session.call(BUS, PATH, BUS, method, params,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NONE, 10000, null, (conn, res) => {
                try {
                    cb?.(conn.call_finish(res), null);
                } catch (e) {
                    cb?.(null, e);
                }
            });
    }

    refresh() {
        this._call('GetCurrentState', null, '(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})', (reply, err) => {
            if (err) {
                logError(err, 'nothing-display: GetCurrentState');
                return;
            }
            this.state = this._parse(reply.recursiveUnpack());
            this._syncLid();
            this.listeners.forEach(fn => fn());
        });
    }

    _parse([serial, monitors, logicals, props]) {
        const mons = monitors.map(([spec, modes, mp]) => {
            const connector = spec[0];
            const m = {
                connector,
                spec,
                builtin: mp['is-builtin'] ?? /^(eDP|LVDS|DSI)/.test(connector),
                name: mp['display-name'] || connector,
                modes: modes.map(([id, w, h, rate, prefScale, scales, mprops]) => ({
                    id, w, h, rate, prefScale, scales,
                    current: !!mprops['is-current'],
                    preferred: !!mprops['is-preferred'],
                })),
            };
            m.current = m.modes.find(x => x.current) ?? null;
            if (m.builtin && m.name === connector)
                m.name = 'Laptop screen';
            return m;
        });
        const logical = logicals.map(([x, y, scale, transform, primary, specs]) => ({
            x, y, scale, transform, primary, connectors: specs.map(s => s[0]),
        }));
        const builtin = mons.find(m => m.builtin) ?? null;
        const externals = mons.filter(m => !m.builtin);
        let mode = 'none';
        if (externals.length && builtin) {
            if (logical.length === 1 && logical[0].connectors.length > 1)
                mode = 'duplicate';
            else if (logical.length >= 2)
                mode = 'extend';
            else if (logical.length === 1 && logical[0].connectors.includes(builtin.connector))
                mode = 'builtin';
            else
                mode = 'external';
        } else if (externals.length > 1) {
            mode = logical.length >= 2 ? 'extend' : 'duplicate';
        }
        return {
            serial, mons, logical, builtin, externals, mode,
            layoutMode: props['layout-mode'] ?? 1,
            canChangeLayout: !!props['supports-changing-layout-mode'],
        };
    }

    /* ---- closing the lid while an external screen is in use ----------- */

    /** An external screen is showing the desktop (extend, duplicate or second screen only). */
    get externalActive() {
        const st = this.state;
        return !!st && st.externals.some(m => st.logical.some(l => l.connectors.includes(m.connector)));
    }

    // logind suspends on lid close unless something holds a 'handle-lid-switch' block inhibitor.
    // We hold one while an external screen is in use; Mutter then just turns the laptop panel off.
    _syncLid() {
        this._lidWanted = this.externalActive;
        if (this._lidWanted && this._lidFd < 0 && !this._lidPending)
            this._takeLid();
        else if (!this._lidWanted)
            this._releaseLid();
    }

    _takeLid() {
        this._lidPending = true;
        Gio.DBus.system.call_with_unix_fd_list('org.freedesktop.login1', '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager', 'Inhibit',
            new GLib.Variant('(ssss)', ['handle-lid-switch', 'Nothing Display',
                'An external screen is in use: closing the lid keeps the computer on', 'block']),
            new GLib.VariantType('(h)'), Gio.DBusCallFlags.NONE, -1, null, null, (conn, res) => {
                this._lidPending = false;
                try {
                    const [reply, fdList] = conn.call_with_unix_fd_list_finish(res);
                    const fd = fdList.steal_fds()[reply.deepUnpack()[0]];
                    if (this._lidWanted && this._lidFd < 0)
                        this._lidFd = fd;
                    else
                        GLib.close(fd);
                } catch (e) {
                    logError(e, 'nothing-display: lid inhibitor');
                }
            });
    }

    _releaseLid() {
        if (this._lidFd >= 0) {
            try {
                GLib.close(this._lidFd);
            } catch (e) {
                logError(e, 'nothing-display: releasing lid inhibitor');
            }
        }
        this._lidFd = -1;
    }

    get connected() {
        const st = this.state;
        return !!st && (st.builtin ? st.externals.length > 0 : st.externals.length > 1);
    }

    _logicalFor(connector) {
        return this.state.logical.find(l => l.connectors.includes(connector));
    }

    // native resolution at its highest refresh rate (the smooth + sharp choice)
    bestMode(mon) {
        const pref = mon.modes.find(m => m.preferred) ??
            [...mon.modes].sort((a, b) => b.w * b.h - a.w * a.h)[0];
        const userRate = this.config.rates?.[`${mon.connector}:${pref.w}x${pref.h}`];
        const same = mon.modes.filter(m => m.w === pref.w && m.h === pref.h);
        const chosen = userRate ? same.find(m => Math.abs(m.rate - userRate) < 0.5) : null;
        return chosen ?? same.sort((a, b) => b.rate - a.rate)[0];
    }

    // mode to use for a monitor that is (or becomes) active
    _modeFor(mon) {
        const lm = this._logicalFor(mon.connector);
        // keep a user-chosen mode if this monitor is active on its own
        if (lm && lm.connectors.length === 1 && mon.current)
            return mon.current;
        return this.bestMode(mon);
    }

    _scaleFor(mon, mode) {
        const lm = this._logicalFor(mon.connector);
        if (lm && lm.connectors.length === 1 && mode.scales.some(s => Math.abs(s - lm.scale) < 0.001))
            return lm.scale;
        return mode.prefScale || 1;
    }

    _single(mon, primary = true) {
        const mode = this._modeFor(mon);
        const scale = this._scaleFor(mon, mode);
        return {mon, mode, scale, x: 0, y: 0, primary};
    }

    _logicalSize(e) {
        const lm = this.state.layoutMode === 2;   // physical layout mode uses pixels
        return lm ? [e.mode.w, e.mode.h] : [Math.round(e.mode.w / e.scale), Math.round(e.mode.h / e.scale)];
    }

    buildLayout(mode) {
        const st = this.state;
        const b = st.builtin, ex = st.externals;
        if (!b && (mode === 'builtin' || mode === 'extend' && ex.length < 2))
            return null;
        if (!b && mode === 'extend')
            return this._row(ex.map((m, i) => this._single(m, i === 0)), 0);
        switch (mode) {
        case 'builtin':
            return [[this._single(b)]];
        case 'external':
            return this._row(ex.map(m => this._single(m)), 0);
        case 'duplicate': {
            const all = [b, ...ex].filter(Boolean);
            const key = m => `${m.w}x${m.h}`;
            const sets = all.map(mon => new Set(mon.modes.map(key)));
            const common = all[0].modes.filter(m => sets.every(s => s.has(key(m))))
                .sort((a, c) => c.w * c.h - a.w * a.h || c.rate - a.rate);
            if (!common.length)
                return null;
            const {w, h} = common[0];
            const group = all.map(mon => {
                const mm = mon.modes.filter(m => m.w === w && m.h === h).sort((a, c) => c.rate - a.rate)[0];
                return {mon, mode: mm};
            });
            const scale = [1, ...group[0].mode.scales].find(s => group.every(g => g.mode.scales.some(x => Math.abs(x - s) < 0.001))) ?? 1;
            return [group.map(g => ({...g, scale, x: 0, y: 0, primary: true}))];
        }
        case 'extend': {
            const primaryExt = this.config.primary === 'external';
            const bEntry = this._single(b, !primaryExt);
            const eEntries = ex.map((m, i) => this._single(m, primaryExt && i === 0));
            return this._arrange(bEntry, eEntries, this.config.position);
        }
        }
        return null;
    }

    // place entries side by side, bottom-aligned (each is its own logical monitor)
    _row(entries, startX) {
        let x = startX;
        const sizes = entries.map(e => this._logicalSize(e));
        const maxH = Math.max(...sizes.map(s => s[1]));
        entries.forEach((e, i) => {
            e.x = x;
            e.y = maxH - sizes[i][1];
            x += sizes[i][0];
        });
        if (!entries.some(e => e.primary))
            entries[0].primary = true;
        return entries.map(e => [e]);
    }

    _arrange(b, exts, position) {
        if (position === 'above') {
            const eRow = this._row(exts, 0).map(g => g[0]);
            const ew = Math.max(...eRow.map(e => e.x + this._logicalSize(e)[0]));
            const eh = Math.max(...eRow.map(e => e.y + this._logicalSize(e)[1]));
            const [bw] = this._logicalSize(b);
            const shift = Math.max(0, Math.round((bw - ew) / 2));
            eRow.forEach(e => (e.x += shift));
            b.x = Math.max(0, Math.round((ew - bw) / 2));
            b.y = eh;
            return [...eRow, b].map(e => [e]);
        }
        const order = position === 'left' ? [...exts, b] : [b, ...exts];
        const hadPrimary = order.some(e => e.primary);
        const rows = this._row(order, 0);
        if (!hadPrimary)
            b.primary = true;
        return rows;
    }

    /* ------------------------------ apply ------------------------------ */

    setMode(mode) {
        if (!this.connected || !this.state)
            return;
        if (mode !== 'builtin') {
            this.config.lastMulti = mode;
            this._saveConfig();
        }
        const layout = this.buildLayout(mode);
        if (layout)
            this._apply(layout, true);
    }

    toggle() {
        if (!this.connected)
            return;
        this.setMode(this.state.mode === 'builtin' ? this.config.lastMulti || 'extend' : 'builtin');
    }

    setPosition(position) {
        this.config.position = position;
        this._saveConfig();
        if (this.state?.mode === 'extend')
            this.setMode('extend');
    }

    setPrimary(which) {
        this.config.primary = which;
        this._saveConfig();
        if (this.state?.mode === 'extend')
            this.setMode('extend');
    }

    // change one monitor's mode, keep the rest of the layout
    setMonitorMode(connector, modeId) {
        const st = this.state;
        const mon = st.mons.find(m => m.connector === connector);
        const newMode = mon?.modes.find(m => m.id === modeId);
        if (!newMode)
            return;
        this.config.rates ??= {};
        this.config.rates[`${connector}:${newMode.w}x${newMode.h}`] = newMode.rate;
        this._saveConfig();

        if (st.mode === 'duplicate') {
            // mirrored screens must share a resolution: retune every screen
            const group = st.mons.filter(m => this._logicalFor(m.connector)).map(m => {
                const mm = m.connector === connector ? newMode
                    : m.modes.filter(x => x.w === newMode.w && x.h === newMode.h).sort((a, c) => c.rate - a.rate)[0];
                return {mon: m, mode: mm};
            });
            if (group.some(g => !g.mode))
                return;
            this._apply([group.map(g => ({...g, scale: 1, x: 0, y: 0, primary: true}))], false);
            return;
        }
        // rebuild the current layout using current modes, swapping this one
        const entries = st.logical.map(l => {
            const m = st.mons.find(x => x.connector === l.connectors[0]);
            const mode = m.connector === connector ? newMode : m.current;
            const scale = mode.scales.some(s => Math.abs(s - l.scale) < 0.001) ? l.scale : mode.prefScale;
            return {mon: m, mode, scale, x: l.x, y: l.y, primary: l.primary, transform: l.transform, _l: l};
        });
        if (entries.length === 1) {
            this._apply([entries], false);
            return;
        }
        // re-flow positions so the screens still touch
        if (st.mode === 'extend') {
            const b = entries.find(e => e.mon.builtin);
            const ex = entries.filter(e => !e.mon.builtin);
            if (b) {
                this._apply(this._arrange(b, ex, this.config.position), false);
                return;
            }
        }
        this._apply(this._row(entries.sort((a, c) => a.x - c.x), 0), false);
    }

    _apply(groups, quiet) {
        const st = this.state;
        const logicals = groups.map(group => {
            const head = group[0];
            const old = this._logicalFor(head.mon.connector);
            return [
                Math.round(head.x), Math.round(head.y), head.scale,
                head.transform ?? (group.length === 1 ? old?.transform ?? 0 : 0),
                !!head.primary,
                group.map(e => [e.mon.connector, e.mode.id, {}]),
            ];
        });
        if (!logicals.some(l => l[4]))
            logicals[0][4] = true;
        const props = {};
        if (st.canChangeLayout)
            props['layout-mode'] = new GLib.Variant('u', st.layoutMode);
        const params = new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [st.serial, METHOD_PERSISTENT, logicals, props]);

        this._fadeOut(() => {
            if (quiet)
                this._autoConfirmNext();
            this._call('ApplyMonitorsConfig', params, null, (_r, err) => {
                if (err) {
                    logError(err, 'nothing-display: ApplyMonitorsConfig');
                    this._unblockShellConfirm();
                    Main.notifyError('Display', `Couldn't switch displays: ${err.message}`);
                    this._fadeIn();
                    this.refresh();
                } else {
                    // fade back in once the new layout is live
                    this._waitForChange();
                }
            });
        });
    }

    // Win+P style switches shouldn't ask "Keep these display settings?"
    _autoConfirmNext() {
        const wm = global.window_manager;
        if (!this._confirmId) {
            this._confirmId = wm.connect('confirm-display-change', () => {
                if (this._autoConfirm) {
                    this._autoConfirm = false;
                    wm.complete_display_change(true);
                    this._unblockShellConfirm();
                }
            });
        }
        this._autoConfirm = true;
        try {
            const id = GObject.signal_handler_find(wm, {signalId: 'confirm-display-change'});
            if (id && id !== this._confirmId) {
                GObject.signal_handler_block(wm, id);
                this._blockedId = id;
            }
        } catch (e) {
            logError(e, 'nothing-display: could not find shell confirm handler');
        }
        if (this._confirmTimeout)
            GLib.source_remove(this._confirmTimeout);
        this._confirmTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
            this._confirmTimeout = 0;
            this._autoConfirm = false;
            this._unblockShellConfirm();
            return GLib.SOURCE_REMOVE;
        });
    }

    _unblockShellConfirm() {
        if (this._blockedId) {
            try {
                GObject.signal_handler_unblock(global.window_manager, this._blockedId);
            } catch (e) {}
            this._blockedId = 0;
        }
    }

    /* ---------------------------- smoothness --------------------------- */

    _fadeOut(then) {
        this._clearFade(true);
        const veil = new St.Widget({
            style: 'background-color: black;',
            opacity: 0,
            reactive: true,
            x: 0, y: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        global.stage.add_child(veil);
        this._veil = veil;
        veil.ease({
            opacity: 255,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => then(),
        });
    }

    _waitForChange() {
        const done = () => {
            if (this._waitId) {
                this._mm.disconnect(this._waitId);
                this._waitId = 0;
            }
            if (this._waitTimeout) {
                GLib.source_remove(this._waitTimeout);
                this._waitTimeout = 0;
            }
            // give the new mode a moment to settle before revealing it
            this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
                this._settleId = 0;
                this._fadeIn();
                return GLib.SOURCE_REMOVE;
            });
        };
        this._waitId = this._mm.connect('monitors-changed', done);
        this._waitTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
            this._waitTimeout = 0;
            done();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fadeIn() {
        const veil = this._veil;
        if (!veil)
            return;
        veil.set_size(global.stage.width, global.stage.height);
        veil.ease({
            opacity: 0,
            duration: 380,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onStopped: () => {
                veil.destroy();
                if (this._veil === veil)
                    this._veil = null;
            },
        });
    }

    _clearFade(destroyVeil) {
        if (this._waitId) {
            this._mm.disconnect(this._waitId);
            this._waitId = 0;
        }
        for (const k of ['_waitTimeout', '_settleId']) {
            if (this[k]) {
                GLib.source_remove(this[k]);
                this[k] = 0;
            }
        }
        if (destroyVeil && this._veil) {
            this._veil.destroy();
            this._veil = null;
        }
    }
}

/* ------------------------------------------------------------------ */
/* Quick Settings tile                                                 */
/* ------------------------------------------------------------------ */

const ModeItem = GObject.registerClass(
class ModeItem extends PopupMenu.PopupBaseMenuItem {
    _init(mode, label) {
        super._init({style_class: 'nd-mode-item'});
        this.mode = mode;
        this.pic = new Pictogram(mode, 42, 22);
        this.add_child(this.pic);
        this.label = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this.add_child(this.label);
        this.label_actor = this.label;
    }

    setActive(on) {
        this.setOrnament(on ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this.pic.active = on;
        this.pic.queue_repaint();
    }
});

const DisplayToggle = GObject.registerClass(
class DisplayToggle extends QuickMenuToggle {
    _init(ctl) {
        super._init({
            title: 'Display',
            iconName: 'video-joined-displays-symbolic',
            toggleMode: false,
        });
        this._ctl = ctl;
        this.menu.setHeader('video-joined-displays-symbolic', 'Display', '');

        this._modeSection = new PopupMenu.PopupMenuSection();
        this._modeItems = MODES.map(m => {
            const item = new ModeItem(m.id, m.label);
            item.connect('activate', () => this._run(() => ctl.setMode(m.id)));
            this._modeSection.addMenuItem(item);
            return item;
        });
        this.menu.addMenuItem(this._modeSection);

        this._emptyItem = new PopupMenu.PopupMenuItem('Connect a screen with HDMI or USB‑C', {reactive: false});
        this.menu.addMenuItem(this._emptyItem);

        this._optSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._optSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Display Settings', () => {
            Main.panel.closeQuickSettings?.();
            const app = Shell.AppSystem.get_default().lookup_app('gnome-display-panel.desktop');
            if (app)
                app.activate();
            else
                GLib.spawn_command_line_async('gnome-control-center display');
        });

        this.connect('clicked', () => {
            if (ctl.connected)
                this._run(() => ctl.toggle(), false);
            else
                this.menu.open();
        });

        this._listener = () => this._sync();
        ctl.listeners.add(this._listener);
        this.connect('destroy', () => ctl.listeners.delete(this._listener));
        this._sync();
    }

    _run(fn, close = true) {
        if (close)
            Main.panel.closeQuickSettings?.();
        // let the menu close animation finish first
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, close ? 200 : 0, () => {
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        const st = this._ctl.state;
        if (!st)
            return;
        const connected = this._ctl.connected;
        const mode = st.mode;
        this.checked = connected && mode !== 'builtin';
        const ext = st.externals[0];
        this.subtitle = connected ? MODE_LABEL[mode] ?? 'On' : 'Not connected';
        const icon = !connected || mode === 'builtin' ? 'video-single-display-symbolic' : 'video-joined-displays-symbolic';
        this.iconName = icon;
        this.menu.setHeader(icon, 'Display', connected ? ext.name : 'Laptop screen only');

        this._modeSection.actor.visible = connected;
        this._emptyItem.visible = !connected;
        this._modeItems.forEach(i => i.setActive(i.mode === mode));

        this._optSection.removeAll();
        if (!connected)
            return;

        // Position + main display (only meaningful when extended)
        if (mode === 'extend' && st.builtin) {
            const pos = new PopupMenu.PopupSubMenuMenuItem(`Position: ${ext.name} on the ${this._ctl.config.position === 'above' ? 'top' : this._ctl.config.position}`, true);
            pos.icon.icon_name = 'view-dual-symbolic';
            for (const [id, text] of [['left', 'Left of laptop'], ['right', 'Right of laptop'], ['above', 'Above laptop']]) {
                const it = pos.menu.addAction(text, () => this._run(() => this._ctl.setPosition(id)));
                it.setOrnament(this._ctl.config.position === id ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            this._optSection.addMenuItem(pos);

            const primary = st.logical.find(l => l.primary);
            const primIsExt = primary && !primary.connectors.includes(st.builtin.connector);
            const main = new PopupMenu.PopupSubMenuMenuItem(`Main display: ${primIsExt ? ext.name : 'Laptop'}`, true);
            main.icon.icon_name = 'starred-symbolic';
            for (const [id, text] of [['builtin', 'Laptop screen'], ['external', ext.name]]) {
                const it = main.menu.addAction(text, () => this._run(() => this._ctl.setPrimary(id)));
                it.setOrnament((id === 'external') === primIsExt ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            this._optSection.addMenuItem(main);
        }

        // Per-screen resolution + refresh rate
        for (const mon of st.mons) {
            if (!mon.current || !this._ctl._logicalFor(mon.connector))
                continue;
            const cur = mon.current;
            const sub = new PopupMenu.PopupSubMenuMenuItem(`${mon.name} · ${fmtRes(cur)} · ${fmtRate(cur.rate)}`, true);
            sub.icon.icon_name = mon.builtin ? 'computer-symbolic' : 'video-display-symbolic';

            const head = t => {
                const h = new PopupMenu.PopupMenuItem(t, {reactive: false});
                h.label.add_style_class_name('nd-heading');
                sub.menu.addMenuItem(h);
            };
            head('Refresh rate');
            const rates = mon.modes.filter(m => m.w === cur.w && m.h === cur.h).sort((a, b) => b.rate - a.rate);
            const seen = new Set();
            for (const m of rates) {
                const k = Math.round(m.rate);
                if (seen.has(k))
                    continue;
                seen.add(k);
                const it = sub.menu.addAction(fmtRate(m.rate) + (k === Math.round(rates[0].rate) ? '  · smoothest' : ''),
                    () => this._run(() => this._ctl.setMonitorMode(mon.connector, m.id)));
                it.setOrnament(Math.round(cur.rate) === k ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            head('Resolution');
            const best = this._ctl.bestMode(mon);
            const resSeen = new Set();
            const resList = [...mon.modes].sort((a, b) => b.w * b.h - a.w * a.h || b.rate - a.rate)
                .filter(m => !resSeen.has(`${m.w}x${m.h}`) && resSeen.add(`${m.w}x${m.h}`)).slice(0, 6);
            for (const m of resList) {
                const top = mon.modes.filter(x => x.w === m.w && x.h === m.h).sort((a, b) => b.rate - a.rate)[0];
                const tag = m.w === best.w && m.h === best.h ? '  · native' : '';
                const it = sub.menu.addAction(`${fmtRes(m)}${tag}`, () => this._run(() => this._ctl.setMonitorMode(mon.connector, top.id)));
                it.setOrnament(m.w === cur.w && m.h === cur.h ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            this._optSection.addMenuItem(sub);
        }
    }
});

const DisplayIndicator = GObject.registerClass(
class DisplayIndicator extends SystemIndicator {
    _init(ctl) {
        super._init();
        this.quickSettingsItems.push(new DisplayToggle(ctl));
    }
});

/* ------------------------------------------------------------------ */
/* Super+P switcher (Windows "Project")                                */
/* ------------------------------------------------------------------ */

const ProjectSwitcherList = GObject.registerClass(
class ProjectSwitcherList extends SwitcherPopup.SwitcherList {
    _init(items) {
        super._init(false);
        this.pics = [];
        for (const item of items) {
            const box = new St.BoxLayout({
                style_class: 'alt-tab-app nd-project-item',
                orientation: Clutter.Orientation.VERTICAL,
                style: 'spacing: 10px; padding: 14px 10px;',
            });
            const pic = new Pictogram(item.id, 112, 56);
            pic.x_align = Clutter.ActorAlign.CENTER;
            pic.active = item.current;
            this.pics.push(pic);
            box.add_child(pic);
            const text = new St.Label({text: item.label, x_align: Clutter.ActorAlign.CENTER});
            text.clutter_text.ellipsize = 0;
            box.add_child(text);
            this.addItem(box, text);
        }
    }
});

const ProjectPopup = GObject.registerClass(
class ProjectPopup extends SwitcherPopup.SwitcherPopup {
    _init(ctl) {
        const current = ctl.state?.mode;
        const items = MODES.map(m => ({...m, current: m.id === current}));
        super._init(items);
        this._ctl = ctl;
        this._switcherList = new ProjectSwitcherList(items);
    }

    show(backward, binding, mask) {
        if (!this._ctl.connected)
            return false;
        return super.show(backward, binding, mask);
    }

    _initialSelection() {
        const cur = this._items.findIndex(i => i.current);
        this._select(cur < 0 ? 0 : (cur + 1) % this._items.length);
    }

    _keyPressHandler(keysym, action) {
        if (action === Meta.KeyBindingAction.SWITCH_MONITOR || keysym === Clutter.KEY_p || keysym === Clutter.KEY_P)
            this._select(this._next());
        else if (keysym === Clutter.KEY_Left)
            this._select(this._previous());
        else if (keysym === Clutter.KEY_Right)
            this._select(this._next());
        else
            return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    _finish(time) {
        const item = this._items[this._selectedIndex];
        super._finish(time);
        if (item && !item.current)
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                this._ctl.setMode(item.id);
                return GLib.SOURCE_REMOVE;
            });
    }
});

/* ------------------------------------------------------------------ */

export default class NothingDisplayExtension extends Extension {
    enable() {
        this._ctl = new DisplayController();
        this._indicator = new DisplayIndicator(this._ctl);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        Main.wm.setCustomKeybindingHandler('switch-monitor',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            (_display, _window, _event, binding) => {
                if (!this._ctl.connected)
                    return;
                const popup = new ProjectPopup(this._ctl);
                if (!popup.show(binding.is_reversed(), binding.get_name(), binding.get_mask()))
                    popup.destroy();
            });
    }

    disable() {
        Main.wm.setCustomKeybindingHandler('switch-monitor',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            Main.wm._startSwitcher.bind(Main.wm));
        this._indicator?.quickSettingsItems.forEach(i => i.destroy());
        this._indicator?.destroy();
        this._indicator = null;
        this._ctl?.destroy();
        this._ctl = null;
    }
}
