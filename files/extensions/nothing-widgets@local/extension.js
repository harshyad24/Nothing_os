// Nothing Widgets — Nothing OS style desktop widgets for GNOME Shell.
// Designs, palette and fonts follow jaxparrow07/nothing-kde-widgets (GPL-3.0),
// re-implemented with St/Clutter because the originals are KDE Plasma QML.
//
// Also: keeps the Nothing-macOS GTK/shell themes, dock and wallpaper in step
// with light/dark mode, and shows notification banners top-right like macOS.
//
// Config: ~/.config/nothing-widgets/config.json (re-read on save).

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup';
import UPowerGlib from 'gi://UPowerGlib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {GlyphEditorDialog, GlyphLibrary, GlyphMatrix} from './glyph.js';

const RED = [0xD7 / 255, 0x19 / 255, 0x21 / 255];
const USER_THEME_UUID = 'user-theme@gnome-shell-extensions.gcampax.github.com';
const DARK_THEME = 'Nothing-macOS';
const LIGHT_THEME = 'Nothing-macOS-Light';

const SMALL = 160;
const WIDE = 340;
const GAP = 20;

const DEFAULT_CONFIG = {
    _help: 'Edit and save: widgets reload automatically. theme: auto | dark | light. ' +
        'city: e.g. "Mumbai" (weather, via open-meteo.com). photo: an image file or a folder (rotates every 10 min). ' +
        'Drag widgets to move them; delete "positions" to reset the layout.',
    theme: 'auto',
    city: '',
    temperatureUnit: 'celsius',
    photo: '',
    photoInterval: 60,
    syncThemes: true,
    notificationsTopRight: true,
    widgets: {
        'clock-large': true,
        'clock-digital': true,
        'clock-analog': true,
        'date': true,
        'battery': true,
        'weather': true,
        'media': true,
        'photo': true,
        'performance': true,
        'glyph': true,
        'wellbeing': true,
    },
    weatherForecast: true,
    weatherAutoLocation: false,
    performanceLayout: 'horizontal',
    layouts: {},
    glyph: '',
    glyphSize: 'small',
    glyphPaused: false,
    youtubeThumbnails: true,
    positions: {},
};

const pad2 = n => String(n).padStart(2, '0');

// big widgets can be laid out horizontally (WIDE x SMALL) or vertically (SMALL x TALL)
const TALL = 2 * SMALL + GAP;
const ORIENTABLE = new Set(['clock-large', 'weather', 'media', 'photo', 'performance', 'wellbeing']);
function isVertical(mgr, id) {
    const l = mgr.config.layouts?.[id] ?? (id === 'performance' ? mgr.config.performanceLayout : null);
    return l === 'vertical';
}

const WIDGET_NAMES = {
    'clock-large': 'Large Clock',
    'clock-digital': 'Digital Clock',
    'clock-analog': 'Analog Clock',
    'date': 'Date',
    'battery': 'Battery',
    'weather': 'Weather',
    'media': 'Media Player',
    'photo': 'Photo Frame',
    'performance': 'Performance',
    'glyph': 'Glyph Matrix',
    'wellbeing': 'Screen Time',
};

// Desktop-icons windows (Ubuntu's DING and similar) cover the whole desktop;
// widgets must sit just above them so they get the clicks.
function isDesktopWindow(mw) {
    if (mw.get_window_type() === 1 /* Meta.WindowType.DESKTOP */)
        return true;
    const title = mw.get_title() ?? '';
    const wmClass = (mw.get_wm_class() ?? '').toLowerCase();
    const appId = (mw.get_gtk_application_id?.() ?? '').toLowerCase();
    return title.startsWith('@!') || title.startsWith('Desktop Icons') ||
        wmClass.includes('ding') || appId.includes('ding') || appId.includes('desktop-icons');
}

function launchApp(desktopId) {
    const app = Shell.AppSystem.get_default().lookup_app(desktopId);
    if (app) {
        app.activate();
        return true;
    }
    return false;
}

function spawn(argv) {
    try {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    } catch (e) {
        logError(e, 'nothing-widgets');
    }
}

function label(text, cls, extra = {}) {
    return new St.Label({text, style_class: cls, y_align: Clutter.ActorAlign.CENTER, ...extra});
}

function fileUri(path) {
    return GLib.filename_to_uri(path, null);
}

/* ------------------------------------------------------------------ */
/* Base widget                                                         */
/* ------------------------------------------------------------------ */

class NWidget {
    constructor(mgr, id, width, height, extraClass = '') {
        this.mgr = mgr;
        this.id = id;
        this.width = width;
        this.height = height;
        this.actor = new St.Widget({
            style_class: `nw-card ${extraClass}`,
            reactive: true,
            width, height,
            layout_manager: new Clutter.BinLayout(),
        });
        this._timeouts = [];
    }

    every(seconds, fn) {
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            fn();
            return GLib.SOURCE_CONTINUE;
        });
        this._timeouts.push(id);
    }

    tick(_now) {}

    themeChanged() {}

    // single click (without dragging)
    activate() {}

    destroy() {
        this.destroyed = true;
        this._timeouts.forEach(id => GLib.source_remove(id));
        this._timeouts = [];
        this.actor.destroy();
    }
}

/* ---------------------------- Clocks ------------------------------- */

class DigitalClock extends NWidget {
    activate() {
        if (!launchApp('org.gnome.clocks.desktop'))
            spawn(['gnome-clocks']);
    }

    constructor(mgr) {
        super(mgr, 'clock-digital', SMALL, SMALL);
        const col = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._h = label('', 'nw-dot nw-clock-digit', {x_align: Clutter.ActorAlign.CENTER});
        this._m = label('', 'nw-dot nw-clock-digit', {x_align: Clutter.ActorAlign.CENTER});
        col.add_child(this._h);
        col.add_child(this._m);
        this.actor.add_child(col);
    }

    tick(now) {
        this._h.text = pad2(this.mgr.hour(now)).split('').join(' ');
        this._m.text = pad2(now.get_minute()).split('').join(' ');
    }
}

class LargeClock extends NWidget {
    activate() {
        if (!launchApp('org.gnome.clocks.desktop'))
            spawn(['gnome-clocks']);
    }

    constructor(mgr) {
        const v = isVertical(mgr, 'clock-large');
        super(mgr, 'clock-large', v ? SMALL : WIDE, v ? TALL : SMALL);
        const col = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const row = new St.BoxLayout({vertical: v, x_align: Clutter.ActorAlign.CENTER});
        const center = {x_align: Clutter.ActorAlign.CENTER};
        this._h = label('', 'nw-dot55 nw-large-digit', center);
        this._c = v ? new St.Widget({style_class: 'nw-large-vcolon', ...center})
            : label(':', 'nw-dot55 nw-large-colon');
        if (v) {
            // the red colon turned sideways: two dots between hours and minutes
            for (let i = 0; i < 2; i++)
                this._c.add_child(new St.Widget({style_class: 'nw-large-vdot', x: i * 22, y: 0}));
        }
        this._m = label('', 'nw-dot55 nw-large-digit', center);
        [this._h, this._c, this._m].forEach(a => row.add_child(a));
        this._sub = label('', 'nw-mono nw-large-sub nw-muted', {...center, style: v ? 'margin-top: 10px;' : ''});
        col.add_child(row);
        col.add_child(this._sub);
        this.actor.add_child(col);
    }

    tick(now) {
        this._h.text = pad2(this.mgr.hour(now));
        this._m.text = pad2(now.get_minute());
        this._c.opacity = now.get_second() % 2 ? 60 : 255;
        const ampm = this.mgr.is24h() ? '' : (now.get_hour() < 12 ? ' · AM' : ' · PM');
        this._sub.text = now.format('%A').toUpperCase() + ampm;
    }
}

class AnalogClock extends NWidget {
    activate() {
        if (!launchApp('org.gnome.clocks.desktop'))
            spawn(['gnome-clocks']);
    }

    constructor(mgr) {
        super(mgr, 'clock-analog', SMALL, SMALL, 'nw-round');
        this._area = new St.DrawingArea({x_expand: true, y_expand: true});
        this._area.connect('repaint', a => this._draw(a));
        this.actor.add_child(this._area);
    }

    tick() {
        this._area.queue_repaint();
    }

    themeChanged() {
        this._area.queue_repaint();
    }

    _draw(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2;
        const fg = this.mgr.dark ? [1, 1, 1] : [0.1, 0.1, 0.1];
        const now = GLib.DateTime.new_now_local();
        const s = now.get_second(), m = now.get_minute() + s / 60, hr = (now.get_hour() % 12) + m / 60;

        for (let i = 0; i < 60; i++) {
            const a = i * Math.PI / 30;
            const big = i % 5 === 0;
            cr.setSourceRGBA(...fg, big ? 0.9 : 0.25);
            cr.arc(cx + Math.sin(a) * R * 0.84, cy - Math.cos(a) * R * 0.84, big ? 2.6 : 1.2, 0, 2 * Math.PI);
            cr.fill();
        }
        const hand = (angle, len, width, rgb, alpha = 1, tail = 0) => {
            cr.setSourceRGBA(...rgb, alpha);
            cr.setLineWidth(width);
            cr.setLineCap(1); // ROUND
            cr.moveTo(cx - Math.sin(angle) * tail, cy + Math.cos(angle) * tail);
            cr.lineTo(cx + Math.sin(angle) * len, cy - Math.cos(angle) * len);
            cr.stroke();
        };
        hand(hr * Math.PI / 6, R * 0.45, R * 0.075, fg);
        hand(m * Math.PI / 30, R * 0.66, R * 0.05, fg);
        hand(s * Math.PI / 30, R * 0.74, 2, RED, 1, R * 0.14);
        cr.setSourceRGBA(...RED, 1);
        cr.arc(cx, cy, R * 0.05, 0, 2 * Math.PI);
        cr.fill();
        cr.$dispose();
    }
}

/* ----------------------------- Date -------------------------------- */

class DateWidget extends NWidget {
    activate() {
        Main.panel.statusArea.dateMenu?.menu.open();
    }

    constructor(mgr) {
        super(mgr, 'date', SMALL, SMALL);
        const col = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._day = label('', 'nw-head nw-date-day', {x_align: Clutter.ActorAlign.CENTER});
        this._num = label('', 'nw-dot nw-date-num', {x_align: Clutter.ActorAlign.CENTER});
        this._mon = label('', 'nw-mono nw-date-month nw-muted', {x_align: Clutter.ActorAlign.CENTER});
        [this._day, this._num, this._mon].forEach(a => col.add_child(a));
        this.actor.add_child(col);
    }

    tick(now) {
        this._day.text = now.format('%a').toUpperCase();
        this._num.text = pad2(now.get_day_of_month());
        this._mon.text = now.format('%b %Y').toUpperCase();
    }
}

/* ---------------------------- Battery ------------------------------ */

const DEVICE_ICONS = {
    'mouse': 'input-mouse-symbolic',
    'keyboard': 'input-keyboard-symbolic',
    'headset': 'audio-headset-symbolic',
    'headphones': 'audio-headphones-symbolic',
    'other-audio': 'audio-headphones-symbolic',
    'speakers': 'audio-speakers-symbolic',
    'gaming-input': 'input-gaming-symbolic',
    'phone': 'phone-symbolic',
    'tablet': 'tablet-symbolic',
    'touchpad': 'input-touchpad-symbolic',
    'pen': 'input-tablet-symbolic',
};

class Ring extends St.DrawingArea {
    static {
        GObject.registerClass(this);
    }

    constructor(mgr, size) {
        super({width: size, height: size});
        this._mgr = mgr;
        this.value = 0;
        this.warnHigh = false;
        this.connect('repaint', () => this._draw());
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const lw = Math.max(4, w * 0.09);
        const r = (Math.min(w, h) - lw) / 2;
        const fg = this._mgr.dark ? [1, 1, 1] : [0.1, 0.1, 0.1];
        cr.setLineWidth(lw);
        cr.setLineCap(1);
        cr.setSourceRGBA(...fg, this._mgr.dark ? 0.14 : 0.2);
        cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
        cr.stroke();
        if (this.value > 0) {
            const warn = this.warnHigh ? this.value >= 85 : this.value <= 20;
            const color = warn ? RED : fg;
            cr.setSourceRGBA(...color, 1);
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(100, this.value) / 100);
            cr.stroke();
        }
        cr.$dispose();
    }
}

class BatteryWidget extends NWidget {
    activate() {
        spawn(['gnome-control-center', 'power']);
    }

    constructor(mgr) {
        super(mgr, 'battery', SMALL, SMALL);
        try {
            this._client = UPowerGlib.Client.new_full(null);
        } catch (e) {
            this._client = null;
        }
        this._box = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this._box);
        this._rings = [];
        this._refresh();
        this.every(30, () => this._refresh());
    }

    themeChanged() {
        this._rings.forEach(r => r.queue_repaint());
    }

    _devices() {
        const out = [];
        if (!this._client)
            return out;
        try {
            const disp = this._client.get_display_device();
            if (disp && disp.is_present)
                out.push({kind: 'pc', pct: Math.round(disp.percentage), charging: disp.state === UPowerGlib.DeviceState.CHARGING || disp.state === UPowerGlib.DeviceState.FULLY_CHARGED});
        } catch (e) {}
        for (const d of this._client.get_devices() ?? []) {
            const kind = UPowerGlib.Device.kind_to_string(d.kind);
            if (['line-power', 'battery', 'ups', 'unknown', 'computer'].includes(kind))
                continue;
            if (d.percentage <= 0)
                continue;
            out.push({kind, pct: Math.round(d.percentage), charging: d.state === UPowerGlib.DeviceState.CHARGING, name: d.model});
        }
        return out.slice(0, 4);
    }

    _refresh() {
        const devs = this._devices();
        this._box.destroy_all_children();
        this._rings = [];
        if (devs.length === 0) {
            this._box.add_child(label('NO\nBATTERY', 'nw-dot nw-bat-small nw-muted', {x_align: Clutter.ActorAlign.CENTER}));
            return;
        }
        if (devs.length === 1) {
            const d = devs[0];
            const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
            const ring = new Ring(this.mgr, 112);
            ring.value = d.pct;
            this._rings.push(ring);
            holder.add_child(ring);
            const inner = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            inner.add_child(label(`${d.pct}`, 'nw-dot55 nw-bat-big', {x_align: Clutter.ActorAlign.CENTER}));
            inner.add_child(label(d.charging ? 'CHARGING' : '%', `nw-mono nw-bat-label ${d.charging ? 'nw-red' : 'nw-muted'}`, {x_align: Clutter.ActorAlign.CENTER}));
            holder.add_child(inner);
            this._box.add_child(holder);
            this._box.add_child(label(d.kind === 'pc' ? 'PC' : d.kind.toUpperCase(), 'nw-mono nw-bat-label nw-muted', {x_align: Clutter.ActorAlign.CENTER}));
            return;
        }
        // grid of up to 4 small rings
        let row = null;
        devs.forEach((d, i) => {
            if (i % 2 === 0) {
                row = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, style: 'spacing: 14px;'});
                this._box.add_child(row);
                if (i > 0)
                    row.style += 'margin-top: 6px;';
            }
            const cell = new St.BoxLayout({vertical: true});
            const holder = new St.Widget({layout_manager: new Clutter.BinLayout()});
            const ring = new Ring(this.mgr, 50);
            ring.value = d.pct;
            this._rings.push(ring);
            holder.add_child(ring);
            holder.add_child(new St.Icon({
                icon_name: d.kind === 'pc' ? 'computer-symbolic' : (DEVICE_ICONS[d.kind] ?? 'bluetooth-active-symbolic'),
                icon_size: 18,
                style_class: d.charging ? 'nw-red' : '',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            }));
            cell.add_child(holder);
            cell.add_child(label(`${d.pct}%`, 'nw-dot55 nw-bat-small', {x_align: Clutter.ActorAlign.CENTER}));
            row.add_child(cell);
        });
    }
}

/* ---------------------------- Weather ------------------------------ */

function weatherInfo(code, isDay) {
    if (code === 0) return [isDay ? 'sunny' : 'partly_cloudy_night', isDay ? 'SUNNY' : 'CLEAR'];
    if (code <= 2) return [isDay ? 'partly_cloudy_day' : 'partly_cloudy_night', 'PARTLY CLOUDY'];
    if (code === 3) return ['cloudy', 'CLOUDY'];
    if (code === 45 || code === 48) return ['rain_or_mist', 'FOG'];
    if (code >= 51 && code <= 57) return ['rain_or_mist', 'DRIZZLE'];
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ['rain_or_mist', 'RAIN'];
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['snow_fall', 'SNOW'];
    if (code >= 95) return ['thunder', 'THUNDERSTORM'];
    return ['cloudy', '—'];
}

class WeatherWidget extends NWidget {
    activate() {
        // click = refresh now
        this._place = null;
        this._fetch();
    }

    constructor(mgr) {
        const v = isVertical(mgr, 'weather');
        const fc = mgr.config.weatherForecast !== false;
        super(mgr, 'weather', v ? SMALL : WIDE, v ? TALL : fc ? SMALL + 86 : SMALL);
        this._fcOn = fc;
        this._v = v;
        this._city = label('', 'nw-mono nw-w-city nw-muted');
        this._temp = label('--°', 'nw-dot55 nw-w-temp');
        this._cond = label('', 'nw-type nw-w-cond');
        this._icon = new St.Icon({icon_size: v ? (fc ? 56 : 84) : 76, x_align: Clutter.ActorAlign.CENTER});
        this._hilo = label('', 'nw-mono nw-w-hilo nw-muted', {x_align: Clutter.ActorAlign.CENTER, style: 'margin-top: 8px;'});
        this._cond.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        // forecast: next hours (horizontal strip) and next days (rows)
        this._hours = new St.BoxLayout({x_expand: true, style_class: 'nw-w-fc-hours'});
        this._days = new St.BoxLayout({vertical: !v ? false : true, x_expand: true, style_class: 'nw-w-fc-days'});
        if (v) {
            // city · icon · temperature · condition · high/low (· next days), top to bottom
            const col = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true});
            this._city.x_align = Clutter.ActorAlign.START;
            const mid = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER});
            this._temp.x_align = Clutter.ActorAlign.CENTER;
            this._cond.x_align = Clutter.ActorAlign.CENTER;
            [this._icon, this._temp, this._cond].forEach(a => mid.add_child(a));
            [this._city, mid, this._hilo].forEach(a => col.add_child(a));
            if (fc)
                col.add_child(this._days);
            this.actor.add_child(col);
        } else {
            const row = new St.BoxLayout({x_expand: true, y_expand: !fc, height: fc ? SMALL - 40 : -1});
            const left = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            [this._city, this._temp, this._cond].forEach(a => left.add_child(a));
            const right = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER});
            right.add_child(this._icon);
            right.add_child(this._hilo);
            row.add_child(left);
            row.add_child(right);
            if (fc) {
                const col = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true});
                col.add_child(row);
                col.add_child(new St.Widget({style_class: 'nw-w-fc-sep', x_expand: true}));
                col.add_child(this._days);
                this.actor.add_child(col);
            } else {
                this.actor.add_child(row);
            }
        }
        this._data = null;
        this._place = null;
        this._locSettings = new Gio.Settings({schema_id: 'org.gnome.system.location'});
        this._locId = this._locSettings.connect('changed::enabled', () => {
            this._place = null;
            this._fetch();
        });
        this._fetch();
        this.every(30 * 60, () => this._fetch());
    }

    destroy() {
        this._locSettings?.disconnect(this._locId);
        if (this._gclue && this._gclueId)
            this._gclue.disconnect(this._gclueId);
        this._gclue = null;
        super.destroy();
    }

    menuItems() {
        const auto = !!this.mgr.config.weatherAutoLocation;
        const fc = this.mgr.config.weatherForecast !== false;
        const rebuild = () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this.mgr._build();
            return GLib.SOURCE_REMOVE;
        });
        return [
            [`${auto ? '✓' : '   '}  Use My Location`, () => {
                this.mgr.config.weatherAutoLocation = !auto;
                this.mgr._saveConfig();
                this._place = null;
                this._fetch();
                if (!auto && !this._locSettings.get_boolean('enabled'))
                    Main.notify('Weather: Use My Location', 'Turn on Location Services in Settings → Privacy & Security → Location. Until then the widget uses your city.');
            }, 'find-location-symbolic'],
            [fc ? 'Hide Forecast' : 'Show Forecast', () => {
                this.mgr.config.weatherForecast = !fc;
                this.mgr._saveConfig();
                rebuild();
            }, 'view-list-bullet-symbolic'],
            ['Refresh Weather', () => this.activate(), 'view-refresh-symbolic'],
        ];
    }

    // GNOME Location Services (Geoclue) → coordinates; GWeather's city list → a name. No network for the name.
    async _locate() {
        if (!this._locSettings.get_boolean('enabled'))
            throw new Error('LOCATION OFF');
        const {default: Geoclue} = await import('gi://Geoclue');
        if (!this._gclue) {
            this._gclue = await new Promise((resolve, reject) =>
                Geoclue.Simple.new('org.gnome.Shell', Geoclue.AccuracyLevel.CITY, null, (_o, res) => {
                    try {
                        resolve(Geoclue.Simple.new_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                }));
            if (this.destroyed)
                throw new Error('gone');
            this._gclueId = this._gclue.connect('notify::location', () => {
                const l = this._gclue.get_location();
                // only follow real moves (> ~5 km), not every Wi-Fi rescan
                if (this._place?.auto && Math.hypot(l.latitude - this._place.lat, l.longitude - this._place.lon) < 0.05)
                    return;
                this._place = null;
                this._fetch();
            });
        }
        const l = this._gclue.get_location();
        let name = '';
        try {
            const {default: GWeather} = await import('gi://GWeather?version=4.0');
            name = GWeather.Location.get_world()?.find_nearest_city(l.latitude, l.longitude)?.get_city_name() ?? '';
        } catch (e) {}
        return {lat: l.latitude, lon: l.longitude, name, auto: true};
    }

    themeChanged() {
        this._render();
    }

    _get(url, cb) {
        const msg = Soup.Message.new('GET', url);
        this.mgr.http?.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            if (this.destroyed)
                return;
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.get_status() !== 200)
                    throw new Error(`HTTP ${msg.get_status()}`);
                cb(JSON.parse(new TextDecoder().decode(bytes.get_data())));
            } catch (e) {
                this._error = 'OFFLINE';
                this._render();
            }
        });
    }

    _fetch() {
        const cfg = this.mgr.config;
        const withPlace = place => {
            this._place = place;
            const unit = cfg.temperatureUnit === 'fahrenheit' ? 'fahrenheit' : 'celsius';
            this._get(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}` +
                `&current=temperature_2m,weather_code,is_day` +
                `&daily=weather_code,temperature_2m_max,temperature_2m_min` +
                `&timezone=auto&forecast_days=6&temperature_unit=${unit}`, d => {
                this._data = d;
                this._error = null;
                this._render();
            });
        };
        const byCity = () => {
            if (!cfg.city && !(cfg.latitude && cfg.longitude)) {
                this._error = cfg.weatherAutoLocation ? 'LOCATION OFF' : 'SET CITY';
                this._render();
                return;
            }
            if (cfg.latitude && cfg.longitude) {
                withPlace({lat: cfg.latitude, lon: cfg.longitude, name: cfg.city || ''});
            } else if (this._place && this._place.query === cfg.city) {
                withPlace(this._place);
            } else {
                this._get(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(cfg.city)}`, d => {
                    const r = d.results?.[0];
                    if (!r) {
                        this._error = 'CITY NOT FOUND';
                        this._render();
                        return;
                    }
                    withPlace({lat: r.latitude, lon: r.longitude, name: r.name, query: cfg.city});
                });
            }
        };
        if (cfg.weatherAutoLocation) {
            if (this._place?.auto) {
                withPlace(this._place);
                return;
            }
            this._locate().then(place => {
                if (!this.destroyed)
                    withPlace(place);
            }).catch(() => {
                if (!this.destroyed)
                    byCity();          // location off or unavailable: fall back to the typed city
            });
        } else {
            byCity();
        }
    }

    _render() {
        if (this._error && !this._data) {
            this._city.text = '● WEATHER';
            this._temp.text = '--°';
            this._cond.text = this._error === 'SET CITY' ? 'Set "city" in\n~/.config/nothing-widgets/config.json'
                : this._error === 'LOCATION OFF' ? 'Turn on Location Services\nor set a city' : this._error;
            this._cond.style_class = 'nw-mono nw-w-hint nw-muted';
            this._icon.gicon = this._gicon('cloudy');
            this._hilo.text = '';
            return;
        }
        if (!this._data)
            return;
        const c = this._data.current, dly = this._data.daily;
        const [icon, text] = weatherInfo(c.weather_code, c.is_day);
        this._city.text = `${this._place?.auto ? '◎' : '●'} ${(this._place?.name || 'MY LOCATION').toUpperCase()}`;
        this._temp.text = `${Math.round(c.temperature_2m)}°`;
        this._cond.text = text;
        this._cond.style_class = 'nw-type nw-w-cond';
        this._icon.gicon = this._gicon(icon);
        this._hilo.text = `H ${Math.round(dly.temperature_2m_max[0])}°  L ${Math.round(dly.temperature_2m_min[0])}°`;
        if (this._fcOn)
            this._renderForecast();
    }

    _renderForecast() {
        const d = this._data, dly = d.daily;
        const cell = (top, iconName, bottom, vertical = true, cls = '') => {
            const b = new St.BoxLayout({vertical, x_expand: true, style_class: `nw-w-fc-cell ${cls}`});
            b.add_child(label(top, 'nw-mono nw-w-fc-top nw-muted', {x_align: Clutter.ActorAlign.CENTER}));
            b.add_child(new St.Icon({gicon: this._gicon(iconName), icon_size: vertical ? 22 : 18,
                x_align: Clutter.ActorAlign.CENTER, style_class: 'nw-w-fc-icon'}));
            b.add_child(label(bottom, 'nw-type nw-w-fc-temp', {x_align: Clutter.ActorAlign.CENTER, x_expand: !vertical}));
            return b;
        };
        this._hours.destroy_all_children();
        this._days.destroy_all_children();
        const days = this._v ? 3 : 5;
        for (let k = 1; k <= days && k < dly.time.length; k++) {
            const day = new Date(`${dly.time[k]}T12:00`).toLocaleDateString([], {weekday: 'short'}).toUpperCase();
            const [ic] = weatherInfo(dly.weather_code[k], 1);
            const lohi = `${Math.round(dly.temperature_2m_max[k])}° ${Math.round(dly.temperature_2m_min[k])}°`;
            this._days.add_child(this._v ? cell(day, ic, lohi, false, 'nw-w-fc-row') : cell(day, ic, lohi));
        }
    }

    _gicon(name) {
        const variant = this.mgr.dark ? 'white' : 'dark';
        return Gio.FileIcon.new(this.mgr.dir.get_child('icons').get_child('weather').get_child(`${name}-${variant}.svg`));
    }
}

/* ----------------------------- Media ------------------------------- */

class Mpris {
    constructor(onChange) {
        this._onChange = onChange;
        this._players = new Map();
        this._bus = Gio.DBus.session;
        this._sub = this._bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', 'org.mpris.MediaPlayer2', Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_c, _s, _p, _i, _sig, params) => {
                const [name, , newOwner] = params.deep_unpack();
                if (newOwner)
                    this._add(name);
                else
                    this._remove(name);
            });
        this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames',
            null, null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
                try {
                    const [names] = c.call_finish(res).deep_unpack();
                    names.filter(n => n.startsWith('org.mpris.MediaPlayer2.')).forEach(n => this._add(n));
                } catch (e) {}
            });
    }

    _add(name) {
        if (this._players.has(name))
            return;
        this._players.set(name, null);
        Gio.DBusProxy.new(this._bus, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null, name,
            '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', null, (_o, res) => {
                try {
                    const proxy = Gio.DBusProxy.new_finish(res);
                    if (this._destroyed || !this._players.has(name))
                        return;
                    const id = proxy.connect('g-properties-changed', () => {
                        this._players.get(name).lastChange = Date.now();
                        this._onChange();
                    });
                    this._players.set(name, {name, proxy, id, lastChange: Date.now()});
                    this._onChange();
                } catch (e) {
                    this._players.delete(name);
                }
            });
    }

    _remove(name) {
        const p = this._players.get(name);
        if (p)
            p.proxy.disconnect(p.id);
        this._players.delete(name);
        this._onChange();
    }

    active() {
        const list = [...this._players.values()].filter(p => p && p.proxy.get_cached_property('Metadata'));
        const status = p => p.proxy.get_cached_property('PlaybackStatus')?.unpack();
        const playing = list.filter(p => status(p) === 'Playing');
        const pool = playing.length ? playing : list.filter(p => status(p) === 'Paused');
        pool.sort((a, b) => b.lastChange - a.lastChange);
        return pool[0] ?? null;
    }

    static info(p) {
        const md = p.proxy.get_cached_property('Metadata')?.recursiveUnpack() ?? {};
        const artist = md['xesam:artist'];
        const app = p.name.replace('org.mpris.MediaPlayer2.', '').split('.')[0];
        return {
            title: md['xesam:title'] || 'Unknown',
            artist: Array.isArray(artist) ? artist.join(', ') : (artist || ''),
            art: md['mpris:artUrl'] || '',
            url: md['xesam:url'] || '',
            trackid: md['mpris:trackid'] || '',
            length: Number(md['mpris:length'] || 0),
            playing: p.proxy.get_cached_property('PlaybackStatus')?.unpack() === 'Playing',
            app,
        };
    }

    call(p, method) {
        p.proxy.call(method, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    // jump to an absolute position (microseconds)
    seekTo(p, info, pos, currentPos) {
        const done = (proxy, res) => {
            try {
                proxy.call_finish(res);
            } catch (e) {
                logError(e, 'nothing-widgets: seek');
            }
        };
        if (info.trackid) {
            p.proxy.call('SetPosition', new GLib.Variant('(ox)', [info.trackid, Math.round(pos)]),
                Gio.DBusCallFlags.NONE, -1, null, done);
        } else {
            p.proxy.call('Seek', new GLib.Variant('(x)', [Math.round(pos - (currentPos ?? 0))]),
                Gio.DBusCallFlags.NONE, -1, null, done);
        }
    }

    position(p, cb) {
        this._bus.call(p.name, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']), null,
            Gio.DBusCallFlags.NONE, 1000, null, (c, res) => {
                try {
                    cb(Number(c.call_finish(res).recursiveUnpack()[0]));
                } catch (e) {
                    cb(-1);
                }
            });
    }

    destroy() {
        this._destroyed = true;
        this._bus.signal_unsubscribe(this._sub);
        for (const p of this._players.values()) {
            if (p)
                p.proxy.disconnect(p.id);
        }
        this._players.clear();
    }
}

const BROWSER_RE = /brave|chrom|firefox|vivaldi|opera|edge|epiphany|librewolf|zen|floorp|plasma-browser/i;

function youtubeId(url) {
    if (!url)
        return null;
    return url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/)?.[1] ?? null;
}

function ytThumbs(id) {
    // 16:9 without black bars first, then smaller fallbacks
    return [`https://i.ytimg.com/vi/${id}/hq720.jpg`, `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`];
}

class MediaWidget extends NWidget {
    activate() {
        // click = bring the playing app / browser tab's window to front
        const p = this._mpris.active();
        if (p) {
            Gio.DBus.session.call(p.name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', 'Raise',
                null, null, Gio.DBusCallFlags.NONE, -1, null, null);
        }
    }

    constructor(mgr) {
        const v = isVertical(mgr, 'media');
        super(mgr, 'media', v ? SMALL : WIDE, v ? TALL : SMALL);
        this._vertical = v;
        const row = new St.BoxLayout({vertical: v, x_expand: true, y_expand: true, style: v ? 'spacing: 10px;' : 'spacing: 14px;'});
        const artSize = v ? 128 : 132;
        this._art = new St.Bin({style_class: 'nw-art nw-art-empty', width: artSize, height: artSize,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        // spinning vinyl disc, shown whenever there is no cover / thumbnail
        this._artIcon = new St.DrawingArea({width: artSize - 8, height: artSize - 8, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._artIcon.set_pivot_point(0.5, 0.5);
        this._artIcon.connect('repaint', a => this._drawDisc(a));
        this._art.set_child(this._artIcon);
        this._spin = new Clutter.PropertyTransition({
            property_name: 'rotation-angle-z', duration: 3600, repeat_count: -1,
            progress_mode: Clutter.AnimationMode.LINEAR,
        });
        this._spin.set_from(0);
        this._spin.set_to(360);
        this._artIcon.add_transition('nw-spin', this._spin);
        this._spin.pause();

        const col = new St.BoxLayout({vertical: true, x_expand: true, y_expand: v, y_align: Clutter.ActorAlign.CENTER});
        this._app = label('', 'nw-mono nw-m-app nw-red');
        this._title = label('', 'nw-type nw-m-title');
        this._artist = label('', 'nw-type nw-m-artist nw-muted');
        [this._title, this._artist].forEach(l => {
            l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        });
        // seek bar: click or drag to jump
        this._seekArea = new St.Widget({
            style_class: 'nw-seek', reactive: true, track_hover: true, x_expand: true,
            layout_manager: new Clutter.BinLayout(),
        });
        this._seekArea._nwNoDrag = true;
        this._progress = new St.Widget({style_class: 'nw-progress', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._fill = new St.Widget({style_class: 'nw-progress-fill', width: 0});
        this._progress.add_child(this._fill);
        this._knob = new St.Widget({style_class: 'nw-knob', opacity: 0});
        this._seekArea.add_child(this._progress);
        this._progress.add_child(this._knob);
        this._seekArea.connect('notify::hover', () => this._showKnob());
        this._seekArea.connect('button-press-event', (a, ev) => {
            if (ev.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            const p = this._mpris.active();
            if (!p || !Mpris.info(p).length)
                return Clutter.EVENT_STOP;
            this._seeking = {grab: global.stage.grab(a), frac: this._fracAt(ev)};
            this._setFrac(this._seeking.frac);
            this._showKnob();
            return Clutter.EVENT_STOP;
        });
        this._seekArea.connect('motion-event', (_a, ev) => {
            if (!this._seeking)
                return Clutter.EVENT_PROPAGATE;
            this._seeking.frac = this._fracAt(ev);
            this._setFrac(this._seeking.frac);
            return Clutter.EVENT_STOP;
        });
        this._seekArea.connect('button-release-event', () => {
            const s = this._seeking;
            if (!s)
                return Clutter.EVENT_PROPAGATE;
            s.grab?.dismiss();
            this._seeking = null;
            this._showKnob();
            const p = this._mpris.active();
            if (p) {
                const info = Mpris.info(p);
                this._mpris.seekTo(p, info, s.frac * info.length, this._lastPos);
                this._lastPos = s.frac * info.length;
            }
            return Clutter.EVENT_STOP;
        });

        const ctrls = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, style: v ? 'spacing: 4px; margin-top: 6px;' : 'spacing: 10px; margin-top: 8px;'});
        const mk = (icon, method, extra = '') => {
            const b = new St.Button({style_class: `nw-btn ${extra}`, child: new St.Icon({icon_name: icon}), can_focus: true});
            b.connect('clicked', () => {
                const p = this._mpris.active();
                if (p)
                    this._mpris.call(p, method);
            });
            ctrls.add_child(b);
            return b;
        };
        mk('media-skip-backward-symbolic', 'Previous');
        this._playBtn = mk('media-playback-start-symbolic', 'PlayPause', 'nw-btn-play');
        mk('media-skip-forward-symbolic', 'Next');

        this._idle = label('NOTHING\nPLAYING', 'nw-dot nw-m-idle nw-faint', v ? {x_align: Clutter.ActorAlign.CENTER} : {});
        if (v) {
            this._idle.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
            [this._app, this._title, this._artist].forEach(l => {
                l.x_align = Clutter.ActorAlign.CENTER;
            });
        }
        [this._app, this._title, this._artist, this._seekArea, ctrls, this._idle].forEach(a => col.add_child(a));
        row.add_child(this._art);
        row.add_child(col);
        this.actor.add_child(row);

        this._artKey = null;
        this._mpris = new Mpris(() => {
            if (!this.destroyed)
                this._update();
        });
        this._update();
    }

    tick() {
        const p = this._mpris.active();
        if (!p || this._seeking)
            return;
        const info = Mpris.info(p);
        if (!info.length)
            return;
        if (!info.playing && this._lastPos !== undefined)
            return;
        this._mpris.position(p, pos => {
            if (this.destroyed || pos < 0 || this._seeking)
                return;
            this._lastPos = pos;
            this._setFrac(pos / info.length);
        });
    }

    _fracAt(ev) {
        const [x] = ev.get_coords();
        const [ax] = this._progress.get_transformed_position();
        const w = this._progress.width || 1;
        return Math.max(0, Math.min(1, (x - ax) / w));
    }

    _setFrac(frac) {
        const w = this._progress.width;
        if (!w)
            return;
        this._fill.width = Math.round(w * frac);
        this._knob.set_position(Math.round(w * frac) - 6, Math.round((this._progress.height - 12) / 2));
        const p = this._mpris.active();
        if (p) {
            const info = Mpris.info(p);
            const fmt = us => {
                const s = Math.max(0, Math.round(us / 1e6));
                return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
            };
            this._app.text = `● ${info.app.toUpperCase()}` + (info.length ? `  ${fmt(frac * info.length)} / ${fmt(info.length)}` : '');
        }
    }

    _showKnob() {
        this._knob.ease({opacity: this._seekArea.hover || this._seeking ? 255 : 0, duration: 120});
    }

    _update() {
        const p = this._mpris.active();
        const has = !!p;
        [this._app, this._title, this._artist, this._seekArea, this._playBtn.get_parent()].forEach(a => {
            a.visible = has;
        });
        this._idle.visible = !has;
        if (!has) {
            this._setArt({key: '', kind: 'none'});
            this._syncSpin();
            this._fill.width = 0;
            this._lastPos = undefined;
            return;
        }
        const info = Mpris.info(p);
        this._app.text = `● ${info.app.toUpperCase()}`;
        this._title.text = info.title;
        this._artist.text = info.artist;
        this._playBtn.child.icon_name = info.playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._syncSpin();
        this._seekArea.visible = info.length > 0;
        if (this._trackKey !== info.trackid + info.title) {
            this._trackKey = info.trackid + info.title;
            this._lastPos = undefined;
            this._fill.width = 0;
        }
        this._setArt(this._artFor(info));
    }

    // Decide where the cover comes from. Browsers in a snap (Brave, Chromium) keep their artwork
    // in a private /tmp nobody else can read, so for browser players fall back to the YouTube thumbnail.
    _artFor(info) {
        const art = info.art;
        if (art.startsWith('file://')) {
            let path = null;
            try {
                [path] = GLib.filename_from_uri(art);
            } catch (e) {}
            if (path && GLib.file_test(path, GLib.FileTest.EXISTS))
                return {key: art, kind: 'file'};
        } else if (art.startsWith('http')) {
            return {key: art, kind: 'http', urls: [art]};
        }
        const id = youtubeId(info.url);
        if (id)
            return {key: `yt:${id}`, kind: 'http', urls: ytThumbs(id)};
        if (BROWSER_RE.test(info.app) && this.mgr.config.youtubeThumbnails !== false && info.title && info.title !== 'Unknown')
            return {key: `q:${info.title}|${info.artist}`, kind: 'search', query: `${info.title} ${info.artist}`.trim()};
        return {key: '', kind: 'none'};
    }

    _applyArt(uri) {
        if (uri) {
            this._art.style_class = 'nw-art';
            this._art.style = `background-image: url("${uri}");`;
            this._artIcon.visible = false;
        } else {
            this._art.style_class = 'nw-art';
            this._art.style = null;
            this._artIcon.visible = true;
        }
        this._syncSpin();
    }

    _syncSpin() {
        const p = this._mpris?.active();
        const playing = !!p && Mpris.info(p).playing;
        if (this._artIcon.visible && playing) {
            if (!this._spin.is_playing())
                this._spin.start();
        } else if (this._spin.is_playing()) {
            this._spin.pause();
        }
    }

    themeChanged() {
        this._artIcon.queue_repaint();
    }

    _drawDisc(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 1;
        const dark = this.mgr.dark;
        // record
        cr.setSourceRGBA(0.04, 0.04, 0.04, 1);
        cr.arc(cx, cy, R, 0, 2 * Math.PI);
        cr.fill();
        // grooves
        cr.setLineWidth(1);
        for (let r = R * 0.42; r < R * 0.97; r += 3.2) {
            cr.setSourceRGBA(1, 1, 1, 0.045 + (Math.round(r) % 3 === 0 ? 0.03 : 0));
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
        }
        // light sheen (fixed relative to disc, makes the spin visible)
        cr.setSourceRGBA(1, 1, 1, 0.10);
        cr.setLineWidth(R * 0.5);
        cr.arc(cx, cy, R * 0.68, -2.4, -1.9);
        cr.stroke();
        cr.arc(cx, cy, R * 0.68, 0.74, 1.24);
        cr.stroke();
        // red label + white dot
        cr.setSourceRGBA(...RED, 1);
        cr.arc(cx, cy, R * 0.32, 0, 2 * Math.PI);
        cr.fill();
        cr.setSourceRGBA(1, 1, 1, 0.9);
        cr.arc(cx + R * 0.17, cy - R * 0.1, R * 0.035, 0, 2 * Math.PI);
        cr.fill();
        // spindle hole in card colour
        if (dark)
            cr.setSourceRGBA(26 / 255, 26 / 255, 26 / 255, 1);
        else
            cr.setSourceRGBA(1, 1, 1, 1);
        cr.arc(cx, cy, R * 0.05, 0, 2 * Math.PI);
        cr.fill();
        // outer rim
        cr.setSourceRGBA(1, 1, 1, dark ? 0.08 : 0.0);
        cr.setLineWidth(1);
        cr.arc(cx, cy, R - 0.5, 0, 2 * Math.PI);
        cr.stroke();
        cr.$dispose();
    }

    _setArt(a) {
        if (a.key === this._artKey)
            return;
        this._artKey = a.key;
        if (a.kind === 'file')
            this._applyArt(a.key);
        else if (a.kind === 'http')
            this._download(a.urls, a.key);
        else if (a.kind === 'search')
            this._ytSearch(a.query, a.key);
        else
            this._applyArt(null);
    }

    // download the first URL that works into the cache, then show it
    _download(urls, key) {
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'nothing-widgets']);
        GLib.mkdir_with_parents(dir, 0o755);
        const path = GLib.build_filenamev([dir, `art-${GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, key, -1)}`]);
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            this._applyArt(fileUri(path));
            return;
        }
        const tryNext = i => {
            if (i >= urls.length) {
                if (this._artKey === key)
                    this._applyArt(null);
                return;
            }
            const msg = Soup.Message.new('GET', urls[i]);
            if (!msg) {
                tryNext(i + 1);
                return;
            }
            this.mgr.http?.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
                if (this.destroyed)
                    return;
                try {
                    const bytes = s.send_and_read_finish(res);
                    if (msg.get_status() !== 200 || bytes.get_size() < 2000)
                        throw new Error('no image');
                    GLib.file_set_contents(path, bytes.get_data());
                    if (this._artKey === key)
                        this._applyArt(fileUri(path));
                } catch (e) {
                    tryNext(i + 1);
                }
            });
        };
        if (this._artKey === key)
            this._applyArt(null);
        tryNext(0);
    }

    // find the video on YouTube by title + channel and use its thumbnail
    _ytSearch(query, key) {
        const cache = this.mgr.ytCache ??= new Map();
        if (cache.has(query)) {
            const id = cache.get(query);
            if (id)
                this._download(ytThumbs(id), key);
            else
                this._applyArt(null);
            return;
        }
        this._applyArt(null);
        const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
        const attempt = n => {
            const msg = Soup.Message.new('GET', url);
            if (!msg)
                return;
            // own short-lived HTTP/1.1 connection: big pages over the shared session can fail mid-read
            msg.force_http1 = true;
            msg.request_headers.replace('Accept-Language', 'en');
            const session = new Soup.Session({
                user_agent: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
                timeout: 20,
            });
            this._ytSession = session;
            session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
                if (this.destroyed)
                    return;
                let id = null;
                try {
                    const bytes = s.send_and_read_finish(res);
                    const html = new TextDecoder().decode(bytes.get_data());
                    id = html.match(/"videoId":"([\w-]{11})"/)?.[1] ?? null;
                } catch (e) {
                    if (n < 1) {
                        attempt(n + 1);
                        return;
                    }
                    logError(e, 'nothing-widgets: YouTube thumbnail search');
                }
                cache.set(query, id);
                if (id && this._artKey === key)
                    this._download(ytThumbs(id), key);
            });
        };
        attempt(0);
    }

    destroy() {
        this._mpris.destroy();
        super.destroy();
    }
}

/* -------------------------- Performance ---------------------------- */

function findCpuTempPath() {
    const want = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'acpitz'];
    const found = {};
    try {
        const en = Gio.File.new_for_path('/sys/class/hwmon').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = en.next_file(null))) {
            const dir = `/sys/class/hwmon/${info.get_name()}`;
            try {
                const name = new TextDecoder().decode(GLib.file_get_contents(`${dir}/name`)[1]).trim();
                if (want.includes(name) && GLib.file_test(`${dir}/temp1_input`, GLib.FileTest.EXISTS))
                    found[name] ??= `${dir}/temp1_input`;
            } catch (e) {}
        }
    } catch (e) {}
    for (const n of want) {
        if (found[n])
            return found[n];
    }
    return null;
}

// Find the GPU to report: a discrete card (NVIDIA / AMD) first, else Intel iGPU.
function findGpu() {
    const read = path => {
        try {
            return new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
        } catch (e) {
            return null;
        }
    };
    const cards = [];
    for (let i = 0; i < 8; i++) {
        const dev = `/sys/class/drm/card${i}/device`;
        const vendor = read(`${dev}/vendor`);
        if (vendor)
            cards.push({dev, card: `/sys/class/drm/card${i}`, vendor});
    }
    const nv = cards.find(c => c.vendor === '0x10de');
    if (nv && GLib.find_program_in_path('nvidia-smi'))
        return {kind: 'nvidia', dev: nv.dev};
    const amd = cards.find(c => c.vendor === '0x1002' && read(`${c.dev}/gpu_busy_percent`) !== null);
    if (amd) {
        let temp = null;
        try {
            const en = Gio.File.new_for_path(`${amd.dev}/hwmon`).enumerate_children('standard::name', 0, null);
            const info = en.next_file(null);
            if (info)
                temp = `${amd.dev}/hwmon/${info.get_name()}/temp1_input`;
        } catch (e) {}
        return {kind: 'amd', dev: amd.dev, temp};
    }
    const intel = cards.find(c => c.vendor === '0x8086' && read(`${c.card}/gt_act_freq_mhz`) !== null);
    if (intel)
        return {kind: 'intel', card: intel.card};
    return null;
}

const PERF_METRICS = [
    ['cpu', 'CPU', '%'],
    ['gpu', 'GPU', '%'],
    ['ram', 'RAM', '%'],
    ['cputemp', 'CPU TEMP', '°'],
    ['gputemp', 'GPU TEMP', '°'],
];

class PerformanceWidget extends NWidget {
    activate() {
        // Ubuntu 26.04 ships Resources as its system monitor; older releases GNOME System Monitor
        if (!launchApp('net.nokyan.Resources.desktop') && !launchApp('org.gnome.SystemMonitor.desktop') &&
            !launchApp('gnome-system-monitor.desktop'))
            spawn(['gnome-system-monitor']);
    }

    constructor(mgr) {
        const vertical = isVertical(mgr, 'performance');
        super(mgr, 'performance',
            vertical ? SMALL : WIDE + GAP + SMALL,
            vertical ? 2 * SMALL + GAP : SMALL);
        this._cells = {};
        if (vertical)
            this._buildVertical();
        else
            this._buildHorizontal();
        this._prev = null;
        this._tempPath = findCpuTempPath();
        this._gpu = findGpu();
        this._sample();
        this.every(2, () => this._sample());
    }

    _buildHorizontal() {
        const row = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 16px;'});
        for (const [key, name] of PERF_METRICS) {
            const cell = new St.BoxLayout({vertical: true});
            const holder = new St.Widget({layout_manager: new Clutter.BinLayout()});
            const ring = new Ring(this.mgr, 78);
            ring.warnHigh = true;
            holder.add_child(ring);
            const val = label('--', 'nw-dot55 nw-perf-val', {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            holder.add_child(val);
            cell.add_child(holder);
            const lab = label(name, 'nw-mono nw-perf-label nw-muted', {x_align: Clutter.ActorAlign.CENTER});
            cell.add_child(lab);
            row.add_child(cell);
            this._cells[key] = {ring, val, lab, name};
        }
        this.actor.add_child(row);
    }

    _buildVertical() {
        const col = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 12px;'});
        for (const [key, name] of PERF_METRICS) {
            const row = new St.BoxLayout({style: 'spacing: 12px;', x_expand: true});
            const ring = new Ring(this.mgr, 46);
            ring.warnHigh = true;
            row.add_child(ring);
            const text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
            const lab = label(name, 'nw-mono nw-perf-vlabel nw-muted');
            const val = label('--', 'nw-dot55 nw-perf-vval');
            text.add_child(lab);
            text.add_child(val);
            row.add_child(text);
            col.add_child(row);
            this._cells[key] = {ring, val, lab, name};
        }
        this.actor.add_child(col);
    }

    themeChanged() {
        Object.values(this._cells).forEach(c => c.ring.queue_repaint());
    }

    _read(path) {
        try {
            return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
        } catch (e) {
            return null;
        }
    }

    _set(key, value, unit) {
        const c = this._cells[key];
        if (!c || this.destroyed)
            return;
        if (value === null) {
            c.ring.value = 0;
            c.val.text = unit;   // a status word such as OFF / N/A
        } else {
            c.ring.value = value;
            c.val.text = `${value}${unit}`;
        }
        c.ring.queue_repaint();
    }

    _sample() {
        const stat = this._read('/proc/stat');
        if (stat) {
            const f = stat.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
            const idle = f[3] + (f[4] || 0);
            const total = f.reduce((a, b) => a + b, 0);
            if (this._prev) {
                const dt = total - this._prev.total, di = idle - this._prev.idle;
                this._set('cpu', dt > 0 ? Math.round(100 * (1 - di / dt)) : 0, '%');
            }
            this._prev = {total, idle};
        }
        const mem = this._read('/proc/meminfo');
        if (mem) {
            const get = k => Number(mem.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0);
            const tot = get('MemTotal'), avail = get('MemAvailable');
            if (tot)
                this._set('ram', Math.round(100 * (tot - avail) / tot), '%');
        }
        const raw = this._tempPath ? this._read(this._tempPath) : null;
        this._set('cputemp', raw ? Math.round(Number(raw) / 1000) : null, raw ? '°' : 'N/A');
        this._sampleGpu();
    }

    _sampleGpu() {
        const g = this._gpu;
        if (!g) {
            this._set('gpu', null, 'N/A');
            this._set('gputemp', null, 'N/A');
            return;
        }
        if (g.kind === 'amd') {
            const busy = this._read(`${g.dev}/gpu_busy_percent`);
            this._set('gpu', busy !== null ? Math.round(Number(busy)) : null, busy !== null ? '%' : 'N/A');
            const t = g.temp ? this._read(g.temp) : null;
            this._set('gputemp', t ? Math.round(Number(t) / 1000) : null, t ? '°' : 'N/A');
            return;
        }
        if (g.kind === 'intel') {
            // no per-user busy counter on i915: use current / max clock as load
            const act = Number(this._read(`${g.card}/gt_act_freq_mhz`));
            const max = Number(this._read(`${g.card}/gt_RP0_freq_mhz`) || this._read(`${g.card}/gt_max_freq_mhz`));
            this._set('gpu', max ? Math.min(100, Math.round(100 * act / max)) : null, max ? '%' : 'N/A');
            this._set('gputemp', null, 'N/A');
            return;
        }
        // NVIDIA: don't wake a sleeping laptop dGPU just to read it
        const state = this._read(`${g.dev}/power/runtime_status`)?.trim();
        if (state && state !== 'active') {
            this._set('gpu', null, 'OFF');
            this._set('gputemp', null, 'OFF');
            return;
        }
        if (this._gpuBusy)
            return;
        this._gpuBusy = true;
        try {
            const proc = Gio.Subprocess.new(['nvidia-smi', '--query-gpu=utilization.gpu,temperature.gpu',
                '--format=csv,noheader,nounits'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (pr, res) => {
                this._gpuBusy = false;
                try {
                    const [, out] = pr.communicate_utf8_finish(res);
                    const [u, t] = (out || '').split('\n')[0].split(',').map(x => parseFloat(x));
                    this._set('gpu', isNaN(u) ? null : Math.round(u), isNaN(u) ? 'N/A' : '%');
                    this._set('gputemp', isNaN(t) ? null : Math.round(t), isNaN(t) ? 'N/A' : '°');
                } catch (e) {
                    this._set('gpu', null, 'N/A');
                    this._set('gputemp', null, 'N/A');
                }
            });
        } catch (e) {
            this._gpuBusy = false;
            this._set('gpu', null, 'N/A');
            this._set('gputemp', null, 'N/A');
        }
    }
}

/* ----------------------------- Photo ------------------------------- */

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|svg)$/i;

class PhotoWidget extends NWidget {
    activate() {
        if (this._current) {
            try {
                Gio.AppInfo.launch_default_for_uri(fileUri(this._current), null);
            } catch (e) {}
        }
    }

    constructor(mgr) {
        const v = isVertical(mgr, 'photo');
        super(mgr, 'photo', v ? SMALL : WIDE, v ? TALL : SMALL, 'nw-flush nw-photo');
        this._index = 0;
        this._show();
        this.every(Math.max(5, Number(this.mgr.config.photoInterval) || 60), () => {
            this._index++;
            this._show();
        });
    }

    _images() {
        let p = this.mgr.config.photo || '';
        if (p.startsWith('~'))
            p = GLib.get_home_dir() + p.slice(1);
        if (!p)
            p = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']);
        if (GLib.file_test(p, GLib.FileTest.IS_DIR)) {
            const out = [];
            const walk = (dir, depth) => {
                let en;
                try {
                    en = Gio.File.new_for_path(dir).enumerate_children('standard::name,standard::type,standard::is-hidden',
                        Gio.FileQueryInfoFlags.NONE, null);
                } catch (e) {
                    return;
                }
                let info;
                while ((info = en.next_file(null))) {
                    if (info.get_is_hidden())
                        continue;
                    const path = GLib.build_filenamev([dir, info.get_name()]);
                    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                        if (depth < 2)
                            walk(path, depth + 1);
                    } else if (IMAGE_EXT.test(info.get_name())) {
                        out.push(path);
                    }
                }
                en.close(null);
            };
            walk(p, 0);
            if (out.length)
                return out.sort();
        } else if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
            return [p];
        }
        return [this.mgr.dir.get_child('assets').get_child('sample.jpeg').get_path()];
    }

    _show() {
        const imgs = this._images();
        const img = imgs[this._index % imgs.length];
        this._current = img;
        this.actor.style = `background-image: url("${fileUri(img)}");`;
    }
}

/* --------------------------- Glyph Matrix --------------------------- */

class GlyphWidget extends NWidget {
    constructor(mgr) {
        const large = mgr.config.glyphSize === 'large';
        const size = large ? 2 * SMALL + GAP : SMALL;
        super(mgr, 'glyph', size, size, 'nw-round nw-glyph');
        this.lib = new GlyphLibrary(mgr.dir, mgr._configDir);
        this.matrix = new GlyphMatrix(Math.round(size * 0.84));
        this.matrix.add_style_class_name('nw-glyph-matrix');
        this.actor.add_child(this.matrix);
        this.matrix.paused = !!mgr.config.glyphPaused;
        this._load();
    }

    _load() {
        const items = this.lib.list().filter(i => i.glyph);
        let cur = items.find(i => i.path === this.mgr.config.glyph);
        if (!cur)
            cur = items.find(i => i.path.endsWith('/orbit.json')) ?? items[0];
        this._path = cur?.path ?? '';
        this.matrix.setGlyph(cur?.glyph ?? null);
    }

    // click: next glyph in the library
    activate() {
        const items = this.lib.list().filter(i => i.glyph);
        if (items.length < 2)
            return;
        const i = items.findIndex(it => it.path === this._path);
        const next = items[(i + 1) % items.length];
        this._choose(next.path, next.glyph);
    }

    _choose(path, glyph) {
        this._path = path;
        this.mgr.config.glyph = path;
        this.mgr._saveConfig();
        this.matrix.setGlyph(glyph);
    }

    themeChanged() {
        this.matrix.queue_repaint();
    }

    menuItems() {
        const large = this.mgr.config.glyphSize === 'large';
        const paused = !!this.mgr.config.glyphPaused;
        return [
            ['Edit Glyph…', () => new GlyphEditorDialog(this.lib, this._path, (p, g) => this._choose(p, g)).open(),
                'document-edit-symbolic'],
            [paused ? 'Play Animation' : 'Pause Animation', () => {
                this.mgr.config.glyphPaused = !paused;
                this.mgr._saveConfig();
                this.matrix.setPaused(!paused);
            }, paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic'],
            [large ? 'Small Size' : 'Large Size', () => {
                this.mgr.config.glyphSize = large ? 'small' : 'large';
                this.mgr._saveConfig();
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this.mgr._build();
                    return GLib.SOURCE_REMOVE;
                });
            }, large ? 'zoom-out-symbolic' : 'zoom-in-symbolic'],
        ];
    }
}

/* ----------------------- Screen time (Wellbeing) ------------------ */

const fmtHM = s => {
    const m = Math.round((s ?? 0) / 60);
    return m >= 60 ? `${Math.floor(m / 60)}H ${pad2(m % 60)}M` : `${m}M`;
};

// 24 columns x 4 dots: one dot per 15 minutes used in that hour; the current hour is red
const HourDots = GObject.registerClass(
class HourDots extends St.DrawingArea {
    _init(width, height) {
        super._init({width, height, x_align: Clutter.ActorAlign.CENTER});
        this.hours = new Array(24).fill(0);
        this.connect('repaint', () => this._draw());
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = this.get_theme_node().get_foreground_color();
        const [R, G, B] = [fg.red / 255, fg.green / 255, fg.blue / 255];
        const now = new Date().getHours();
        const cw = w / 24, rows = 4, rh = h / rows;
        const r = Math.min(cw, rh) * 0.3;
        for (let i = 0; i < 24; i++) {
            const lit = Math.min(rows, Math.round((this.hours[i] ?? 0) / 15));
            for (let k = 0; k < rows; k++) {
                const on = k < lit;
                if (i === now && (on || k === 0))
                    cr.setSourceRGBA(...RED, on ? 1 : 0.45);
                else
                    cr.setSourceRGBA(R, G, B, on ? 0.95 : 0.13);
                cr.arc((i + 0.5) * cw, h - (k + 0.5) * rh, on ? r * 1.15 : r * 0.8, 0, 2 * Math.PI);
                cr.fill();
            }
        }
        cr.$dispose();
    }
});

class WellbeingWidget extends NWidget {
    activate() {
        const app = GLib.build_filenamev([GLib.get_home_dir(), 'fusion-os', 'app', 'fusion_os.py']);
        if (GLib.file_test(app, GLib.FileTest.EXISTS))
            spawn(['env', 'FUSION_PAGE=wellbeing', 'python3', app]);
        else
            spawn(['gnome-control-center', 'wellbeing']);
    }

    constructor(mgr) {
        const v = isVertical(mgr, 'wellbeing');
        super(mgr, 'wellbeing', v ? SMALL : WIDE, v ? TALL : SMALL);
        this._v = v;
        const col = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true});
        const head = new St.BoxLayout({x_expand: true});
        head.add_child(label('● SCREEN TIME', 'nw-mono nw-wb-label nw-muted', {x_expand: true}));
        this._delta = label('', 'nw-mono nw-wb-delta nw-muted');
        if (!v)
            head.add_child(this._delta);
        this._total = label('--', `nw-dot55 ${v ? 'nw-wb-total-v' : 'nw-wb-total'}`);
        col.add_child(head);
        col.add_child(this._total);
        if (v) {
            col.add_child(this._delta);
            // most-used app, big, fills the middle of the card
            this._hero = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER,
                style_class: 'nw-wb-hero'});
            col.add_child(this._hero);
            this._apps = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'nw-wb-apps'});
            col.add_child(this._apps);
        } else {
            col.add_child(new St.Widget({y_expand: true}));
            this._dots = new HourDots(WIDE - 44, 30);
            col.add_child(this._dots);
            const axis = new St.BoxLayout({x_expand: true, style_class: 'nw-wb-axis'});
            ['00', '06', '12', '18', '24'].forEach((t, i) => axis.add_child(label(t, 'nw-mono nw-wb-tick nw-faint',
                {x_expand: i < 4, x_align: i === 4 ? Clutter.ActorAlign.END : Clutter.ActorAlign.START})));
            col.add_child(axis);
        }
        this.actor.add_child(col);
        this._refresh();
        this.every(60, () => this._refresh());
    }

    themeChanged() {
        this._dots?.queue_repaint();
    }

    _refresh() {
        const cli = GLib.build_filenamev([GLib.get_home_dir(), 'fusion-os', 'app', 'fusion_cli.py']);
        if (!GLib.file_test(cli, GLib.FileTest.EXISTS)) {
            this._total.text = '--';
            this._delta.text = 'NEEDS FUSION_OS';
            return;
        }
        let proc;
        try {
            proc = Gio.Subprocess.new(['python3', cli, 'wellbeing-widget'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            return;
        }
        proc.communicate_utf8_async(null, null, (p, res) => {
            if (this.destroyed)
                return;
            try {
                const [, out] = p.communicate_utf8_finish(res);
                this._render(JSON.parse(out));
            } catch (e) {}
        });
    }

    _render(d) {
        if (d.error)
            return;
        this._total.text = d.tracking === false && !d.total ? 'PAUSED' : fmtHM(d.total);
        if (d.average > 0) {
            const pct = Math.round((d.total / d.average - 1) * 100);
            this._delta.text = `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}% VS AVG`;
            this._delta.style_class = `nw-mono nw-wb-delta ${pct > 25 ? 'nw-red' : 'nw-muted'}`;
        } else {
            this._delta.text = 'TODAY';
        }
        if (this._dots) {
            this._dots.hours = d.hours ?? [];
            this._dots.queue_repaint();
        }
        if (this._apps) {
            this._apps.destroy_all_children();
            this._hero.destroy_all_children();
            const apps = d.apps ?? [];
            const iconFor = (a, size) => {
                const sys = Shell.AppSystem.get_default();
                const app = sys.lookup_app(`${a.app_id}.desktop`) ?? sys.lookup_app(a.app_id);
                return app ? app.create_icon_texture(size)
                    : new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: size});
            };
            const short = a => (a.name ?? a.app_id).replace(/ Web Browser$/, '');
            const dots = (n, of) => '●'.repeat(n) + '·'.repeat(Math.max(0, of - n));
            const total = d.total || 1;
            if (apps.length) {
                const top = apps[0];
                this._hero.add_child(label('MOST USED', 'nw-mono nw-wb-hero-label nw-muted'));
                const row = new St.BoxLayout({x_expand: true, style_class: 'nw-wb-hero-row'});
                row.add_child(iconFor(top, 40));
                const info = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
                const nm = label(short(top), 'nw-type nw-wb-hero-name');
                nm.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                info.add_child(nm);
                info.add_child(label(fmtHM(top.seconds), 'nw-dot55 nw-wb-hero-time'));
                row.add_child(info);
                this._hero.add_child(row);
                // share of today's screen time: 12 dots
                this._hero.add_child(label(dots(Math.max(1, Math.round(top.seconds / total * 12)), 12), 'nw-mono nw-wb-hero-bar'));
                this._hero.add_child(label(`${Math.round(top.seconds / total * 100)}% OF TODAY`, 'nw-mono nw-wb-hero-pct nw-muted'));
            } else {
                this._hero.add_child(label('NO APPS\nYET TODAY', 'nw-mono nw-wb-hero-label nw-muted'));
            }
            for (const a of apps.slice(1, 4)) {
                const row = new St.BoxLayout({x_expand: true, style_class: 'nw-wb-app'});
                row.add_child(iconFor(a, 20));
                const info = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'nw-wb-app-info'});
                const line = new St.BoxLayout({x_expand: true});
                const name = label(short(a), 'nw-type nw-wb-app-name', {x_expand: true});
                name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                line.add_child(name);
                line.add_child(label(fmtHM(a.seconds), 'nw-mono nw-wb-app-time nw-muted'));
                info.add_child(line);
                info.add_child(label(dots(Math.max(1, Math.round(a.seconds / total * 10)), 10), 'nw-mono nw-wb-app-bar'));
                row.add_child(info);
                this._apps.add_child(row);
            }
        }
    }
}

/* ------------------------------------------------------------------ */
/* Manager                                                             */
/* ------------------------------------------------------------------ */

const WIDGET_CLASSES = {
    'clock-large': LargeClock,
    'clock-digital': DigitalClock,
    'clock-analog': AnalogClock,
    'date': DateWidget,
    'battery': BatteryWidget,
    'weather': WeatherWidget,
    'media': MediaWidget,
    'photo': PhotoWidget,
    'performance': PerformanceWidget,
    'glyph': GlyphWidget,
    'wellbeing': WellbeingWidget,
};

// default layout (relative to the top-left of the primary monitor's work area)
const DEFAULT_LAYOUT = {
    'clock-large': [0, 0],
    'weather': [0, SMALL + GAP],
    'media': [0, 2 * (SMALL + GAP)],
    'clock-digital': [WIDE + GAP, 0],
    'clock-analog': [WIDE + GAP + SMALL + GAP, 0],
    'date': [WIDE + GAP, SMALL + GAP],
    'battery': [WIDE + GAP + SMALL + GAP, SMALL + GAP],
    'photo': [WIDE + GAP, 2 * (SMALL + GAP)],
    'performance': [0, 3 * (SMALL + GAP)],
    'glyph': [WIDE + GAP + SMALL + GAP, 3 * (SMALL + GAP)],
    'wellbeing': [0, 4 * (SMALL + GAP)],
};

export default class NothingWidgetsExtension extends Extension {
    enable() {
        this._signals = [];
        this._widgets = [];
        this.dark = true;
        this.http = new Soup.Session({user_agent: 'nothing-widgets-gnome', timeout: 20});

        this._configDir = GLib.build_filenamev([GLib.get_user_config_dir(), 'nothing-widgets']);
        this._configPath = GLib.build_filenamev([this._configDir, 'config.json']);
        this._loadConfig();

        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._connect(this._iface, 'changed::color-scheme', () => this._syncScheme());
        this._connect(this._iface, 'changed::clock-format', () => this._tick());

        // container lives in the window group, just above the wallpaper and desktop icons
        this._box = new St.Widget({style_class: 'nw-dark', reactive: false});
        global.window_group.add_child(this._box);
        this._connect(global.display, 'restacked', () => this._restack());
        this._connect(Main.layoutManager, 'monitors-changed', () => this._build());
        this._connect(Main.layoutManager, 'startup-complete', () => this._build());

        // macOS-style notifications: banners in the top-right corner
        this._oldBannerAlign = Main.messageTray.bannerAlignment;
        if (this.config.notificationsTopRight)
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;

        this._monitor = Gio.File.new_for_path(this._configPath).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._connect(this._monitor, 'changed', (_m, _f, _o, ev) => {
            if (ev !== Gio.FileMonitorEvent.CHANGES_DONE_HINT && ev !== Gio.FileMonitorEvent.CREATED)
                return;
            if (this._selfWrite && Date.now() - this._selfWrite < 1500)
                return;
            this._loadConfig();
            Main.messageTray.bannerAlignment = this.config.notificationsTopRight ? Clutter.ActorAlign.END : this._oldBannerAlign;
            this._syncScheme();
            this._build();
        });

        this._syncScheme();
        this._build();

        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        this._signals.forEach(([obj, id]) => obj.disconnect(id));
        this._signals = [];
        this._monitor?.cancel();
        this._monitor = null;
        this._closeMenu();
        this._destroyWidgets();
        this._box?.destroy();
        this._box = null;
        if (this._oldBannerAlign !== undefined)
            Main.messageTray.bannerAlignment = this._oldBannerAlign;
        this.http?.abort();
        this.http = null;
        this._iface = null;
        this._userTheme = null;
        this._drag = null;
    }

    _connect(obj, sig, fn) {
        this._signals.push([obj, obj.connect(sig, fn)]);
    }

    /* ---------- config ---------- */

    _loadConfig() {
        let cfg = {};
        try {
            const [, bytes] = GLib.file_get_contents(this._configPath);
            cfg = JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            if (!GLib.file_test(this._configPath, GLib.FileTest.EXISTS)) {
                this.config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
                this._saveConfig();
                return;
            }
            // keep previous config on a JSON typo
            if (this.config)
                return;
        }
        this.config = {...JSON.parse(JSON.stringify(DEFAULT_CONFIG)), ...cfg};
        this.config.widgets = {...DEFAULT_CONFIG.widgets, ...(cfg.widgets ?? {})};
        this.config.positions = cfg.positions ?? {};
    }

    _saveConfig() {
        GLib.mkdir_with_parents(this._configDir, 0o755);
        this._selfWrite = Date.now();
        GLib.file_set_contents(this._configPath, JSON.stringify(this.config, null, 2));
    }

    /* ---------- theme ---------- */

    _syncScheme() {
        const scheme = this._iface.get_string('color-scheme');
        const sysDark = scheme === 'prefer-dark';
        const t = this.config.theme;
        this.dark = t === 'dark' ? true : t === 'light' ? false : sysDark;
        if (this._box)
            this._box.style_class = this.dark ? 'nw-dark' : 'nw-light';
        this._widgets.forEach(w => w.themeChanged());

        if (!this.config.syncThemes)
            return;
        // GTK theme: only manage it if a Nothing-macOS theme is in use
        const gtk = this._iface.get_string('gtk-theme');
        const wantGtk = sysDark ? DARK_THEME : LIGHT_THEME;
        if (gtk.startsWith(DARK_THEME) && gtk !== wantGtk)
            this._iface.set_string('gtk-theme', wantGtk);

        // Shell theme via the User Themes extension
        const ut = this._getUserThemeSettings();
        if (ut) {
            const cur = ut.get_string('name');
            if (cur.startsWith(DARK_THEME) && cur !== wantGtk)
                ut.set_string('name', wantGtk);
        }

        const src = Gio.SettingsSchemaSource.get_default();

        // Tray icons (Steam, Discord, ...): monochrome, dark on the light bar and light on the dark bar
        if (this.config.monoTrayIcons !== false && src.lookup('org.gnome.shell.extensions.appindicator', true)) {
            const tray = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.appindicator'});
            const bright = sysDark ? 0.2 : -0.9;
            if (tray.get_double('icon-saturation') !== 1.0)
                tray.set_double('icon-saturation', 1.0);
            if (Math.abs(tray.get_double('icon-brightness') - bright) > 0.001)
                tray.set_double('icon-brightness', bright);
        }

        // Dock tint
        if (src.lookup('org.gnome.shell.extensions.dash-to-dock', true)) {
            const dock = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.dash-to-dock'});
            const col = sysDark ? '#000000' : '#ffffff';
            if (dock.get_boolean('custom-background-color') && dock.get_string('background-color') !== col)
                dock.set_string('background-color', col);
        }
    }

    _getUserThemeSettings() {
        if (this._userTheme)
            return this._userTheme;
        const ext = Main.extensionManager.lookup(USER_THEME_UUID);
        if (!ext)
            return null;
        try {
            const dir = ext.dir.get_child('schemas').get_path();
            const src = Gio.SettingsSchemaSource.new_from_directory(dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = src.lookup('org.gnome.shell.extensions.user-theme', true);
            this._userTheme = schema ? new Gio.Settings({settings_schema: schema}) : null;
        } catch (e) {
            this._userTheme = null;
        }
        return this._userTheme;
    }

    /* ---------- time ---------- */

    is24h() {
        return this._iface?.get_string('clock-format') !== '12h';
    }

    hour(now) {
        if (this.is24h())
            return now.get_hour();
        const h = now.get_hour() % 12;
        return h === 0 ? 12 : h;
    }

    _tick() {
        const now = GLib.DateTime.new_now_local();
        for (const w of this._widgets) {
            try {
                w.tick(now);
            } catch (e) {
                logError(e, `nothing-widgets: ${w.id}`);
            }
        }
    }

    /* ---------- layout ---------- */

    _destroyWidgets() {
        this._widgets.forEach(w => w.destroy());
        this._widgets = [];
    }

    _build() {
        if (!this._box)
            return;
        this._destroyWidgets();
        const mon = Main.layoutManager.primaryMonitor;
        if (!mon)
            return;
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const ox = wa.x + 40, oy = wa.y + 30;

        const placed = [];
        const overlaps = (x, y, w, h) => placed.some(r => x < r[0] + r[2] + GAP && x + w + GAP > r[0] && y < r[1] + r[3] + GAP && y + h + GAP > r[1]);
        const clampPos = (w, x, y) => [Math.max(mon.x, Math.min(x, mon.x + mon.width - w.width)),
            Math.max(mon.y, Math.min(y, mon.y + mon.height - w.height))];
        const created = [];
        for (const [id, Cls] of Object.entries(WIDGET_CLASSES)) {
            if (!this.config.widgets[id])
                continue;
            try {
                created.push(new Cls(this));
            } catch (e) {
                logError(e, `nothing-widgets: failed to create ${id}`);
            }
        }
        // widgets the user has placed keep their spot; new ones take their default spot if it is
        // free, otherwise the first free gap on the desktop (so a new widget never lands on another)
        const saved = created.filter(w => this.config.positions[w.id]);
        const fresh = created.filter(w => !this.config.positions[w.id]);
        let moved = false;
        for (const w of [...saved, ...fresh]) {
            let x, y;
            if (this.config.positions[w.id]) {
                [x, y] = clampPos(w, ...this.config.positions[w.id]);
            } else {
                const [dx, dy] = DEFAULT_LAYOUT[w.id];
                [x, y] = clampPos(w, ox + dx, oy + dy);
                if (overlaps(x, y, w.width, w.height)) {
                    search:
                    for (let yy = oy; yy + w.height <= wa.y + wa.height; yy += 20) {
                        for (let xx = ox; xx + w.width <= wa.x + wa.width; xx += 20) {
                            if (!overlaps(xx, yy, w.width, w.height)) {
                                [x, y] = [xx, yy];
                                break search;
                            }
                        }
                    }
                }
                this.config.positions[w.id] = [x, y];
                moved = true;
            }
            placed.push([x, y, w.width, w.height]);
            w.actor.set_position(x, y);
            this._box.add_child(w.actor);
            this._makeDraggable(w);
            this._widgets.push(w);
        }
        if (moved && Object.keys(this.config.positions).length > fresh.length)
            this._saveConfig();
        this._tick();
        this._restack();
    }

    _restack() {
        if (!this._box)
            return;
        const wg = global.window_group;
        // GNOME 48+ moved this to global.compositor
        const actors = global.compositor?.get_window_actors?.() ?? global.get_window_actors?.() ?? [];
        let desk = null;
        for (const act of actors) {
            const mw = act.meta_window;
            if (!mw || act.get_parent() !== wg)
                continue;
            if (isDesktopWindow(mw) && (!desk || wg.get_children().indexOf(act) > wg.get_children().indexOf(desk)))
                desk = act;
        }
        const below = desk ?? Main.layoutManager._backgroundGroup;
        if (below && below.get_parent() === wg)
            wg.set_child_above_sibling(this._box, below);
        else
            wg.set_child_below_sibling(this._box, null);
    }

    _makeDraggable(w) {
        const a = w.actor;
        a.connect('button-press-event', (_actor, ev) => {
            const button = ev.get_button();
            if (button === 3) {
                this._openMenu(w, ev);
                return Clutter.EVENT_STOP;
            }
            if (button !== 1 || this._drag)
                return Clutter.EVENT_PROPAGATE;
            // let buttons inside a widget (media controls) handle their own clicks
            for (let s = global.stage.get_event_actor(ev); s && s !== a; s = s.get_parent()) {
                if (s instanceof St.Button || s._nwNoDrag)
                    return Clutter.EVENT_PROPAGATE;
            }
            const [sx, sy] = ev.get_coords();
            this._drag = {w, sx, sy, ax: a.x, ay: a.y, moved: false, grab: global.stage.grab(a)};
            return Clutter.EVENT_STOP;
        });
        a.connect('motion-event', (_actor, ev) => {
            const d = this._drag;
            if (!d || d.w !== w)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = ev.get_coords();
            const dx = x - d.sx, dy = y - d.sy;
            if (!d.moved && Math.abs(dx) + Math.abs(dy) < 6)
                return Clutter.EVENT_STOP;
            if (!d.moved) {
                d.moved = true;
                a.get_parent()?.set_child_above_sibling(a, null);
                a.ease({scale_x: 1.04, scale_y: 1.04, opacity: 225, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                a.set_pivot_point(0.5, 0.5);
            }
            a.set_position(Math.round((d.ax + dx) / 10) * 10, Math.round((d.ay + dy) / 10) * 10);
            return Clutter.EVENT_STOP;
        });
        a.connect('button-release-event', (_actor, ev) => {
            const d = this._drag;
            if (!d || d.w !== w || ev.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            d.grab?.dismiss();
            this._drag = null;
            a.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            if (d.moved) {
                this.config.positions[w.id] = [a.x, a.y];
                this._saveConfig();
            } else {
                try {
                    w.activate();
                } catch (e) {
                    logError(e, `nothing-widgets: ${w.id} click`);
                }
            }
            return Clutter.EVENT_STOP;
        });
    }

    /* ---------- right-click menu ---------- */

    _openMenu(w, ev) {
        this._closeMenu();
        const [x, y] = ev.get_coords();
        this._menuAnchor = new St.Widget({width: 1, height: 1, opacity: 0, x, y});
        Main.uiGroup.add_child(this._menuAnchor);
        const menu = new PopupMenu.PopupMenu(this._menuAnchor, 0, St.Side.TOP);
        this._menu = menu;
        Main.uiGroup.add_child(menu.actor);
        this._menuManager = new PopupMenu.PopupMenuManager(this._menuAnchor);
        this._menuManager.addMenu(menu);

        for (const [text, fn, icon] of w.menuItems?.() ?? [])
            menu.addAction(text, fn, icon);
        if (ORIENTABLE.has(w.id)) {
            const v = isVertical(this, w.id);
            menu.addAction(v ? 'Horizontal Layout' : 'Vertical Layout', () => this._setLayout(w.id, v ? 'horizontal' : 'vertical'),
                v ? 'view-dual-symbolic' : 'view-list-symbolic');
        }
        menu.addAction(`Remove ${WIDGET_NAMES[w.id]}`, () => this._setWidget(w.id, false), 'list-remove-symbolic');

        const hidden = Object.keys(WIDGET_CLASSES).filter(id => !this.config.widgets[id]);
        if (hidden.length) {
            const sub = new PopupMenu.PopupSubMenuMenuItem('Add Widget', true);
            sub.icon.icon_name = 'list-add-symbolic';
            for (const id of hidden)
                sub.menu.addAction(WIDGET_NAMES[id], () => this._setWidget(id, true));
            menu.addMenuItem(sub);
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction('Reset Layout', () => {
            this.config.positions = {};
            this._saveConfig();
            this._build();
        }, 'view-grid-symbolic');
        menu.addAction('Widget Settings…', () => {
            try {
                Gio.AppInfo.launch_default_for_uri(fileUri(this._configPath), null);
            } catch (e) {
                spawn(['gnome-text-editor', this._configPath]);
            }
        }, 'preferences-system-symbolic');

        menu.connect('open-state-changed', (_m, open) => {
            if (!open)
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    if (this._menu === menu)
                        this._closeMenu();
                    return GLib.SOURCE_REMOVE;
                });
        });
        menu.open(true);
    }

    _closeMenu() {
        const menu = this._menu, anchor = this._menuAnchor;
        this._menu = null;
        this._menuAnchor = null;
        if (menu) {
            this._menuManager?.removeMenu(menu);
            menu.destroy();
        }
        this._menuManager = null;
        anchor?.destroy();
    }

    _setLayout(id, layout) {
        this.config.layouts = {...this.config.layouts ?? {}, [id]: layout};
        if (id === 'performance')
            this.config.performanceLayout = layout;
        this._saveConfig();
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._build();
            return GLib.SOURCE_REMOVE;
        });
    }

    _setWidget(id, on) {
        this.config.widgets[id] = on;
        if (on)
            delete this.config.positions[id];
        this._saveConfig();
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._build();
            return GLib.SOURCE_REMOVE;
        });
    }
}
