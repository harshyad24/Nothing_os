/* FUSION_OS · Wellbeing: per-app active screen time.
 *
 * Counts the app whose window has keyboard focus. The clock stops when:
 *   - there has been no keyboard/mouse input for 2 minutes (unless an app inhibits idle,
 *     e.g. a playing video or a game: then watching still counts),
 *   - the screen is locked (GNOME also disables extensions there, which flushes the clock),
 *   - the Activities overview is open or no window is focused,
 *   - tracking is paused from the tile.
 * Finished segments go to backend/wellbeing.py (SQLite in ~/.local/share/fusion-os) once a minute.
 * Only app id, name and start/end times are recorded. */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {CLI, DotBar, fmtDuration, notify, openDetails} from './common.js';

const IDLE_MS = 2 * 60 * 1000;
const FLUSH_S = 60;
const WARN_BEFORE_S = 5 * 60;
const REMIND_EVERY_S = 15 * 60;
const ICON = 'org.gnome.Settings-wellbeing-symbolic';
const INHIBIT_IDLE = 8;

export class WellbeingTracker {
    constructor() {
        this.listeners = new Set();
        this.today = null;          // last answer from the daemon
        this.tracking = true;
        this._cur = null;           // {app_id, start}
        this._pending = [];
        this._meta = {};
        this._idle = false;
        this._watching = false;     // idle but an app inhibits idle (video, game)
        this._notified = {};        // `${day}|${app}` -> {warned, reachedAt}
        this._reqId = 0;
        this._waiting = new Map();

        this._startDaemon();
        this._tracker = Shell.WindowTracker.get_default();
        this._sigs = [
            [global.display, global.display.connect('notify::focus-window', () => this._sync())],
            [Main.overview, Main.overview.connect('showing', () => this._sync())],
            [Main.overview, Main.overview.connect('hidden', () => this._sync())],
            [Main.sessionMode, Main.sessionMode.connect('updated', () => this._sync())],
        ];
        this._idleMon = global.backend.get_core_idle_monitor();
        this._idleWatch = this._idleMon.add_idle_watch(IDLE_MS, () => this._onIdle());
        this._activeWatch = 0;
        this._flushTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, FLUSH_S, () => {
            this.flush();
            return GLib.SOURCE_CONTINUE;
        });
        this._request({cmd: 'today'}).then(d => {
            this.tracking = d.tracking !== false;
            this._sync();
        }).catch(() => this._sync());
    }

    /* ---------- daemon (one long-lived Python process, line-delimited JSON) ---------- */
    _startDaemon() {
        try {
            this._proc = Gio.Subprocess.new(['python3', CLI, 'wellbeing-daemon'],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            logError(e, 'FUSION_OS wellbeing: daemon');
            this._proc = null;
            return;
        }
        this._stdin = this._proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({base_stream: this._proc.get_stdout_pipe(), close_base_stream: true});
        this._readLine();
        this._proc.wait_async(null, () => {
            // stdin was closed on destroy, or the process died: answer waiting callers
            for (const w of this._waiting.values())
                w.reject(new Error('wellbeing daemon stopped'));
            this._waiting.clear();
            if (!this._destroyed && (this._restarts = (this._restarts ?? 0) + 1) <= 5)
                GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 5, () => { this._startDaemon(); return GLib.SOURCE_REMOVE; });
        });
    }

    _readLine() {
        this._stdout.read_line_async(GLib.PRIORITY_LOW, null, (s, res) => {
            let line;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch {
                return;
            }
            if (line === null)
                return;
            try {
                const msg = JSON.parse(line);
                const w = this._waiting.get(msg.id);
                this._waiting.delete(msg.id);
                if (msg.ok) {
                    if (msg.data?.apps)
                        this._setToday(msg.data);
                    w?.resolve(msg.data);
                } else {
                    w?.reject(new Error(msg.error));
                }
            } catch (e) {
                logError(e, 'FUSION_OS wellbeing: bad reply');
            }
            this._readLine();
        });
    }

    _request(req) {
        if (!this._proc)
            return Promise.reject(new Error('wellbeing daemon not running'));
        const id = ++this._reqId;
        return new Promise((resolve, reject) => {
            this._waiting.set(id, {resolve, reject});
            try {
                this._stdin.write_all(new TextEncoder().encode(`${JSON.stringify({...req, id})}\n`), null);
            } catch (e) {
                this._waiting.delete(id);
                reject(e);
            }
        });
    }

    _setToday(d) {
        this.today = d;
        this._checkLimits();
        for (const fn of this.listeners)
            fn();
    }

    /* ---------- what is being used right now ---------- */
    _currentApp() {
        if (!this.tracking || this._idle && !this._watching)
            return null;
        if (Main.sessionMode.isLocked || Main.overview.visible)
            return null;
        const win = global.display.focus_window;
        if (!win || win.skip_taskbar)
            return null;
        const app = this._tracker.get_window_app(win);
        if (!app)
            return null;
        const id = app.is_window_backed() ? `wmclass:${win.get_wm_class() ?? 'unknown'}` : app.get_id();
        if (!this._meta[id]) {
            const gicon = app.get_icon?.();
            this._meta[id] = {name: app.get_name() ?? id, icon: gicon?.to_string?.() ?? ''};
        }
        return id;
    }

    _sync() {
        const id = this._currentApp();
        if (this._cur?.app_id === id)
            return;
        const now = Date.now() / 1000;
        if (this._cur)
            this._pending.push({app_id: this._cur.app_id, start: this._cur.start, end: now});
        this._cur = id ? {app_id: id, start: now} : null;
        for (const fn of this.listeners)
            fn();
    }

    _onIdle() {
        // A video, call or game that inhibits idle still counts as use.
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
            'IsInhibited', new GLib.Variant('(u)', [INHIBIT_IDLE]), new GLib.VariantType('(b)'),
            Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                let inhibited = false;
                try {
                    [inhibited] = conn.call_finish(res).deepUnpack();
                } catch {}
                if (this._destroyed)
                    return;
                this._idle = true;
                this._watching = inhibited;
                this._sync();
                if (inhibited) {
                    // re-check while nobody touches the keyboard: the video may end
                    this._inhibitTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
                        this._inhibitTimer = 0;
                        if (this._idle)
                            this._onIdle();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                if (!this._activeWatch) {
                    this._activeWatch = this._idleMon.add_user_active_watch(() => {
                        this._activeWatch = 0;
                        this._idle = false;
                        this._watching = false;
                        if (this._inhibitTimer) {
                            GLib.source_remove(this._inhibitTimer);
                            this._inhibitTimer = 0;
                        }
                        this._sync();
                    });
                }
            });
    }

    /* ---------- storage + limits ---------- */
    flush() {
        const now = Date.now() / 1000;
        if (this._cur && now - this._cur.start >= 1) {
            this._pending.push({app_id: this._cur.app_id, start: this._cur.start, end: now});
            this._cur.start = now;
        }
        if (!this._pending.length)
            return this._request({cmd: 'today'}).catch(() => {});
        const segments = this._pending;
        this._pending = [];
        const apps = {};
        for (const s of segments)
            apps[s.app_id] = this._meta[s.app_id];
        return this._request({cmd: 'add', segments, apps}).catch(e => {
            this._pending.unshift(...segments);      // keep them for the next try
            log(`FUSION_OS wellbeing: ${e.message}`);
        });
    }

    /* Seconds per app for today including the unsaved part. */
    usage() {
        const map = new Map();
        for (const a of this.today?.apps ?? [])
            map.set(a.app_id, {...a});
        const now = Date.now() / 1000;
        const extra = [...this._pending, ...this._cur ? [{...this._cur, end: now}] : []];
        for (const s of extra) {
            const e = map.get(s.app_id) ?? {app_id: s.app_id, seconds: 0, ...this._meta[s.app_id]};
            e.seconds += s.end - s.start;
            map.set(s.app_id, e);
        }
        const apps = [...map.values()].sort((a, b) => b.seconds - a.seconds);
        return {apps, total: apps.reduce((t, a) => t + a.seconds, 0), limits: this.today?.limits ?? {}};
    }

    _checkLimits() {
        const day = this.today?.day;
        if (!day)
            return;
        const {apps, limits} = this.usage();
        const now = Date.now() / 1000;
        for (const a of apps) {
            const lim = limits[a.app_id];
            if (!lim?.enabled)
                continue;
            const max = lim.minutes * 60;
            const key = `${day}|${a.app_id}`;
            const st = this._notified[key] ??= {warned: false, reachedAt: 0};
            const name = a.name ?? a.app_id;
            if (a.seconds >= max) {
                const inUse = this._cur?.app_id === a.app_id;
                if (!st.reachedAt || inUse && now - st.reachedAt >= REMIND_EVERY_S) {
                    st.reachedAt = now;
                    const shellApp = Shell.AppSystem.get_default().lookup_app(a.app_id);
                    const actions = shellApp?.get_state() === Shell.AppState.RUNNING
                        ? [['Close app', () => shellApp.request_quit()]] : [];
                    notify('Wellbeing', ICON, `Time limit reached: ${name}`,
                        `You have used ${name} for ${fmtDuration(a.seconds)} today (limit ${fmtDuration(max)}).`, actions);
                }
            } else if (a.seconds >= max - WARN_BEFORE_S && !st.warned) {
                st.warned = true;
                notify('Wellbeing', ICON, `${fmtDuration(max - a.seconds)} left for ${name}`,
                    `Your daily limit for ${name} is ${fmtDuration(max)}.`);
            }
        }
    }

    setTracking(on) {
        this.tracking = on;
        this._sync();
        this.flush();
        this._request({cmd: 'set-tracking', value: on}).catch(() => {});
    }

    destroy() {
        this._sync();
        this.tracking = false;
        this._sync();                   // closes the running segment
        this.flush();
        this._destroyed = true;
        for (const [obj, id] of this._sigs)
            obj.disconnect(id);
        this._idleMon.remove_watch(this._idleWatch);
        if (this._activeWatch)
            this._idleMon.remove_watch(this._activeWatch);
        if (this._inhibitTimer)
            GLib.source_remove(this._inhibitTimer);
        GLib.source_remove(this._flushTimer);
        // closing stdin lets the daemon finish the last write and exit on EOF
        try {
            this._stdin?.close(null);
        } catch {}
        this.listeners.clear();
    }
}

/* ---------- one app row: icon · name · time, dot bar under it ---------- */
const AppRow = GObject.registerClass(
class AppRow extends PopupMenu.PopupBaseMenuItem {
    _init() {
        super._init({reactive: false, style_class: 'fos-app-row'});
        const col = new St.BoxLayout({vertical: true, x_expand: true});
        const top = new St.BoxLayout({x_expand: true, style_class: 'fos-app-top'});
        this._icon = new St.Icon({icon_size: 16, style_class: 'fos-app-icon'});
        this._name = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._time = new St.Label({style_class: 'fos-size', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._icon);
        top.add_child(this._name);
        top.add_child(this._time);
        this._bar = new DotBar({height: 10, step: 7, radius: 1.8});
        col.add_child(top);
        col.add_child(this._bar);
        this.add_child(col);
    }

    set(a, scale, limit) {
        const app = Shell.AppSystem.get_default().lookup_app(a.app_id);
        this._icon.gicon = app?.get_icon() ?? (a.icon ? Gio.Icon.new_for_string(a.icon) : null);
        if (!this._icon.gicon)
            this._icon.icon_name = 'application-x-executable-symbolic';
        this._name.text = app?.get_name() ?? a.name ?? a.app_id;
        if (limit?.enabled) {
            const max = limit.minutes * 60;
            this._time.text = `${fmtDuration(a.seconds)} / ${fmtDuration(max)}`;
            this._time.style_class = a.seconds >= max ? 'fos-size fos-over' : 'fos-size';
            this._bar.setFraction(a.seconds / Math.max(max, a.seconds), max / Math.max(max, a.seconds));
        } else {
            this._time.text = fmtDuration(a.seconds);
            this._time.style_class = 'fos-size';
            this._bar.setFraction(scale ? a.seconds / scale : 0);
        }
    }
});

export const WellbeingToggle = GObject.registerClass(
class WellbeingToggle extends QuickMenuToggle {
    _init(tracker) {
        super._init({title: 'Wellbeing', iconName: ICON, toggleMode: true});
        this._t = tracker;
        this.menu.setHeader(ICON, 'Screen time', '');

        this._empty = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._empty.label.add_style_class_name('fos-detail');
        this.menu.addMenuItem(this._empty);
        this._rows = [];
        this._rowSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._rowSection);
        this._note = new PopupMenu.PopupMenuItem('Idle time and the lock screen are not counted', {reactive: false});
        this._note.label.add_style_class_name('fos-detail');
        this.menu.addMenuItem(this._note);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Wellbeing details & limits', () => openDetails('wellbeing'));
        this.menu.addAction('Screen Time & Breaks (GNOME)', () => {
            Main.panel.closeQuickSettings?.();
            const app = Shell.AppSystem.get_default().lookup_app('gnome-wellbeing-panel.desktop');
            if (app)
                app.activate();
            else
                GLib.spawn_command_line_async('gnome-control-center wellbeing');
        });

        this.connect('clicked', () => this._t.setTracking(this.checked));
        this._listener = () => this._sync();
        this._t.listeners.add(this._listener);
        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._t.flush();
                this._sync();
                this._live = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 15, () => {
                    this._sync();
                    return GLib.SOURCE_CONTINUE;
                });
            } else if (this._live) {
                GLib.source_remove(this._live);
                this._live = 0;
            }
        });
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._sync();
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('destroy', () => {
            this._t.listeners.delete(this._listener);
            GLib.source_remove(this._tick);
            if (this._live)
                GLib.source_remove(this._live);
        });
        this._sync();
    }

    _sync() {
        const u = this._t.usage();
        this.checked = this._t.tracking;
        this.subtitle = this._t.tracking ? `${fmtDuration(u.total)} today` : 'Paused';
        this.menu.setHeader(ICON, 'Screen time', this._t.tracking
            ? `${fmtDuration(u.total)} today` : 'Tracking paused: nothing is recorded');
        const top = u.apps.filter(a => a.seconds >= 30).slice(0, 6);
        this._empty.visible = !top.length;
        this._empty.label.text = this._t.today ? 'No app use recorded yet today' : 'Starting…';
        while (this._rows.length < top.length) {
            const r = new AppRow();
            this._rows.push(r);
            this._rowSection.addMenuItem(r);
        }
        const scale = top[0]?.seconds ?? 0;
        this._rows.forEach((r, i) => {
            r.visible = i < top.length;
            if (i < top.length)
                r.set(top[i], scale, u.limits[top[i].app_id]);
        });
    }
});
