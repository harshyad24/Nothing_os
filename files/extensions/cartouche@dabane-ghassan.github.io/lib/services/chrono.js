// A timer and a stopwatch that live in the island (local addition, not part of upstream Cartouche).
//
// GNOME Clocks keeps its running timers and stopwatch to itself (no D-Bus, no settings), so the
// island keeps its own. Both run on the wall clock and are saved to
// ~/.local/state/cartouche/chrono.json: they survive a shell restart or a log out.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

const STATE_DIR = GLib.build_filenamev([GLib.get_user_state_dir(), 'cartouche']);
const STATE_FILE = GLib.build_filenamev([STATE_DIR, 'chrono.json']);
const SLOW_MS = 250;
const FAST_MS = 100;
const MISSED_MS = 10 * 60 * 1000;   // a timer that ran out while the shell was off: still told if this recent
const DEFAULT_PRESETS = [60, 180, 300, 600, 900, 1500];

function now() {
    return GLib.get_real_time() / 1000;
}

/** 5:00, 1:02:03; a timer rounds up, so it reads 5:00 for its whole first second. */
export function formatChrono(ms, {up = false, tenths = false} = {}) {
    ms = Math.max(0, ms);
    const total = up ? Math.ceil(ms / 1000 - 1e-6) : Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    let text = h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
    if (tenths)
        text += `.${Math.floor((ms % 1000) / 100)}`;
    return text;
}

/** 5 min, 1 h 30 min, 45 s */
export function describeDuration(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const parts = [];
    if (h)
        parts.push(`${h} h`);
    if (m)
        parts.push(`${m} min`);
    if (s && !h)
        parts.push(`${s} s`);
    return parts.join(' ') || '0 s';
}

export const Chrono = GObject.registerClass({
    Signals: {
        'changed': {},
        'tick': {},
        'finished': {param_types: [GObject.TYPE_DOUBLE]},  // the timer's length, in ms
    },
}, class Chrono extends GObject.Object {
    _init() {
        super._init();
        // timer: {duration, endsAt (running), left (paused), running}   all in ms
        // stopwatch: {base, startedAt (running), running, laps: [split ms]}
        this.timer = null;
        this.stopwatch = null;
        this._fast = false;
        this._tickId = 0;
        this._load();
        this._sync();
    }

    // ------------------------------------------------------------------ reading

    get active() {
        return !!(this.timer || this.stopwatch);
    }

    get timerLeft() {
        const t = this.timer;
        if (!t)
            return 0;
        return t.running ? Math.max(0, t.endsAt - now()) : t.left;
    }

    get timerFraction() {
        const t = this.timer;
        return t && t.duration > 0 ? Math.min(1, this.timerLeft / t.duration) : 0;
    }

    get stopwatchElapsed() {
        const s = this.stopwatch;
        if (!s)
            return 0;
        return s.base + (s.running ? now() - s.startedAt : 0);
    }

    /** Presets for new timers: GNOME Clocks' saved timers first, then the usual ones. */
    get presets() {
        const seconds = [];
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            if (source?.lookup('org.gnome.clocks', true)) {
                const saved = new Gio.Settings({schema_id: 'org.gnome.clocks'}).get_value('timers').recursiveUnpack();
                for (const t of saved) {
                    const d = Number(t?.duration);
                    if (Number.isFinite(d) && d > 0)
                        seconds.push(Math.round(d));
                }
            }
        } catch (_e) {
            // no Clocks: the usual presets
        }
        for (const d of DEFAULT_PRESETS) {
            if (seconds.length >= 6)
                break;
            seconds.push(d);
        }
        return [...new Set(seconds)].slice(0, 6).sort((a, b) => a - b);
    }

    // ------------------------------------------------------------------ timer

    startTimer(seconds) {
        const ms = Math.max(1, Math.round(seconds)) * 1000;
        this.timer = {duration: ms, endsAt: now() + ms, left: ms, running: true};
        this._commit();
    }

    addToTimer(seconds) {
        const t = this.timer;
        if (!t) {
            this.startTimer(seconds);
            return;
        }
        const ms = seconds * 1000;
        if (t.running)
            t.endsAt += ms;
        else
            t.left += ms;
        t.duration = Math.max(t.duration + ms, this.timerLeft);
        this._commit();
    }

    toggleTimer() {
        const t = this.timer;
        if (!t)
            return;
        if (t.running) {
            t.left = this.timerLeft;
            t.running = false;
        } else {
            t.endsAt = now() + t.left;
            t.running = true;
        }
        this._commit();
    }

    cancelTimer() {
        this.timer = null;
        this._commit();
    }

    // ------------------------------------------------------------------ stopwatch

    startStopwatch() {
        this.stopwatch = {base: 0, startedAt: now(), running: true, laps: []};
        this._commit();
    }

    toggleStopwatch() {
        const s = this.stopwatch;
        if (!s) {
            this.startStopwatch();
            return;
        }
        if (s.running) {
            s.base = this.stopwatchElapsed;
            s.running = false;
        } else {
            s.startedAt = now();
            s.running = true;
        }
        this._commit();
    }

    lap() {
        const s = this.stopwatch;
        if (!s?.running)
            return;
        s.laps.push(this.stopwatchElapsed);
        if (s.laps.length > 99)
            s.laps.shift();
        this._commit();
    }

    resetStopwatch() {
        this.stopwatch = null;
        this._commit();
    }

    /** The last lap's length and number, or null. */
    get lastLap() {
        const laps = this.stopwatch?.laps ?? [];
        if (!laps.length)
            return null;
        const n = laps.length;
        return {number: n, ms: laps[n - 1] - (n > 1 ? laps[n - 2] : 0)};
    }

    // ------------------------------------------------------------------ running

    /** Tenths of a second while the dashboard shows the stopwatch. */
    setFast(fast) {
        if (fast === this._fast)
            return;
        this._fast = fast;
        this._stopTick();
        this._sync();
    }

    _sync() {
        const running = this.timer?.running || this.stopwatch?.running;
        if (!running) {
            this._stopTick();
            return;
        }
        if (this._tickId)
            return;
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._fast ? FAST_MS : SLOW_MS, () => {
            if (this.timer?.running && this.timerLeft <= 0) {
                this._finish();
                if (!(this.timer?.running || this.stopwatch?.running)) {
                    this._tickId = 0;
                    return GLib.SOURCE_REMOVE;
                }
            }
            this.emit('tick');
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTick() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
    }

    _finish() {
        const duration = this.timer.duration;
        this.timer = null;
        this._save();
        this.emit('changed');
        this.emit('finished', duration);
    }

    _commit() {
        this._save();
        this._sync();
        this.emit('changed');
    }

    // ------------------------------------------------------------------ saved state

    _load() {
        try {
            const [, bytes] = GLib.file_get_contents(STATE_FILE);
            const state = JSON.parse(new TextDecoder().decode(bytes));
            this.stopwatch = state.stopwatch ?? null;
            const t = state.timer ?? null;
            if (t?.running && t.endsAt <= now()) {
                // ran out while the shell was not running
                this.timer = null;
                if (now() - t.endsAt < MISSED_MS) {
                    this._missedId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                        this._missedId = 0;
                        this.emit('finished', t.duration);
                        return GLib.SOURCE_REMOVE;
                    });
                }
            } else {
                this.timer = t;
            }
        } catch (_e) {
            this.timer = null;
            this.stopwatch = null;
        }
    }

    _save() {
        try {
            GLib.mkdir_with_parents(STATE_DIR, 0o700);
            GLib.file_set_contents(STATE_FILE, JSON.stringify({timer: this.timer, stopwatch: this.stopwatch}));
        } catch (e) {
            console.error(`Cartouche: could not save the timer: ${e.message}`);
        }
    }

    destroy() {
        this._stopTick();
        if (this._missedId)
            GLib.source_remove(this._missedId);
        this._missedId = 0;
        this._save();
    }
});
