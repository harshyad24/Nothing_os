// The timer and stopwatch in the opened island (local addition, not part of upstream Cartouche).
//
// Three faces:
//   big    the left column, where the player would be, when nothing is playing
//   slim   one row under the player and the calendar, when something is playing
//   setup  presets for a new timer, and a stopwatch, when nothing is running yet

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {vbox} from '../compat.js';
import {describeDuration, formatChrono} from '../services/chrono.js';

export const TIMER_ICON = Gio.ThemedIcon.new_from_names(['timer-symbolic', 'alarm-symbolic']);
export const STOPWATCH_ICON = Gio.ThemedIcon.new_from_names(['stopwatch-symbolic', 'timer-symbolic', 'alarm-symbolic']);
const LAP_ICON = Gio.ThemedIcon.new_from_names(['flag-outline-thin-symbolic', 'mail-flag-symbolic', 'emblem-important-symbolic']);
export const TIMER_TINT = '#ff9f0a';
export const STOPWATCH_TINT = '#30d158';

function button(gicon, styleClass, onClick, accessibleName) {
    const b = new St.Button({
        style_class: `cartouche-button ${styleClass}`,
        can_focus: true,
        accessible_name: accessibleName,
        child: new St.Icon({gicon}),
        y_align: Clutter.ActorAlign.CENTER,
    });
    b.connect('clicked', () => onClick());
    return b;
}

function textButton(text, styleClass, onClick, accessibleName = text) {
    const b = new St.Button({
        style_class: `cartouche-button ${styleClass}`,
        can_focus: true,
        label: text,
        accessible_name: accessibleName,
        y_align: Clutter.ActorAlign.CENTER,
    });
    b.connect('clicked', () => onClick());
    return b;
}

function symbolic(name) {
    return new Gio.ThemedIcon({name});
}

/** One running clock: the timer or the stopwatch. */
class ChronoRow {
    constructor(kind, chrono) {
        this.kind = kind;
        this._chrono = chrono;
        const timer = kind === 'timer';
        this.actor = vbox({style_class: `cartouche-chrono-item cartouche-chrono-${kind}`});

        this._head = new St.BoxLayout({style_class: 'cartouche-chrono-head'});
        this._leadIcon = new St.Icon({gicon: timer ? TIMER_ICON : STOPWATCH_ICON, style_class: 'cartouche-chrono-lead-icon'});
        this._lead = new St.Bin({style_class: 'cartouche-chrono-lead', child: this._leadIcon, y_align: Clutter.ActorAlign.CENTER});
        this._lead.style = `background-color: ${timer ? TIMER_TINT : STOPWATCH_TINT};`;
        const text = vbox({style_class: 'cartouche-chrono-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._caption = new St.Label({style_class: 'cartouche-caption'});
        this._digits = new St.Label({style_class: 'cartouche-chrono-digits'});
        text.add_child(this._caption);
        text.add_child(this._digits);
        this._head.add_child(this._lead);
        this._head.add_child(text);

        this._track = new St.Widget({style_class: 'cartouche-track cartouche-chrono-track', x_expand: true,
            layout_manager: new Clutter.BinLayout()});
        this._fill = new St.Widget({style_class: 'cartouche-track-fill', x_expand: true, y_expand: true});
        this._fill.style = `background-color: ${TIMER_TINT};`;
        this._fill.set_pivot_point(0, 0);
        this._track.add_child(this._fill);
        this._track.visible = timer;

        this._controls = new St.BoxLayout({style_class: 'cartouche-controls cartouche-chrono-controls', x_align: Clutter.ActorAlign.CENTER});
        if (timer) {
            this._side = textButton('+1:00', 'cartouche-control cartouche-chrono-add', () => chrono.addToTimer(60), 'Add one minute');
            this._main = button(symbolic('media-playback-pause-symbolic'), 'cartouche-control cartouche-control-main', () => chrono.toggleTimer(), 'Pause or resume the timer');
            this._end = button(symbolic('media-playback-stop-symbolic'), 'cartouche-control', () => chrono.cancelTimer(), 'Cancel the timer');
        } else {
            this._side = button(LAP_ICON, 'cartouche-control', () => chrono.lap(), 'Lap');
            this._main = button(symbolic('media-playback-pause-symbolic'), 'cartouche-control cartouche-control-main', () => chrono.toggleStopwatch(), 'Pause or resume the stopwatch');
            this._end = button(symbolic('edit-undo-symbolic'), 'cartouche-control', () => chrono.resetStopwatch(), 'Reset the stopwatch');
        }
        this._controls.add_child(this._side);
        this._controls.add_child(this._main);
        this._controls.add_child(this._end);

        this.actor.add_child(this._head);
        this.actor.add_child(this._track);
        this.actor.add_child(this._controls);
        this._slim = null;
        this.setSlim(false);
    }

    /** Slim: controls at the end of the one row; big: under the digits, like the player. */
    setSlim(slim) {
        if (slim === this._slim)
            return;
        this._slim = slim;
        this._controls.get_parent()?.remove_child(this._controls);
        if (slim) {
            this._head.add_child(this._controls);
            this.actor.add_style_pseudo_class('slim');
        } else {
            this.actor.add_child(this._controls);
            this.actor.remove_style_pseudo_class('slim');
        }
    }

    update() {
        const c = this._chrono;
        if (this.kind === 'timer') {
            const t = c.timer;
            if (!t)
                return;
            this._digits.text = formatChrono(c.timerLeft, {up: true});
            this._caption.text = t.running ? `Timer · ${describeDuration(Math.round(t.duration / 1000))}` : 'Timer · Paused';
            this._fill.scale_x = c.timerFraction;
            this._main.child.gicon = symbolic(t.running ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        } else {
            const s = c.stopwatch;
            if (!s)
                return;
            this._digits.text = formatChrono(c.stopwatchElapsed, {tenths: true});
            const lap = c.lastLap;
            const state = s.running ? 'Stopwatch' : 'Stopwatch · Paused';
            this._caption.text = lap ? `${state} · Lap ${lap.number} ${formatChrono(lap.ms, {tenths: true})}` : state;
            this._main.child.gicon = symbolic(s.running ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
            this._side.reactive = s.running;
            this._side.opacity = s.running ? 255 : 90;
        }
    }
}

export class ChronoPanel {
    constructor(chrono, {onOpenClocks}) {
        this._chrono = chrono;
        this.actor = vbox({style_class: 'cartouche-chrono', y_align: Clutter.ActorAlign.CENTER});
        this._timer = new ChronoRow('timer', chrono);
        this._stopwatch = new ChronoRow('stopwatch', chrono);

        // a new timer or stopwatch
        this._setup = vbox({style_class: 'cartouche-chrono-setup'});
        const title = new St.BoxLayout({style_class: 'cartouche-chrono-setup-title'});
        title.add_child(new St.Icon({gicon: TIMER_ICON, style_class: 'cartouche-chrono-setup-icon', y_align: Clutter.ActorAlign.CENTER}));
        title.add_child(new St.Label({text: 'Timer', style_class: 'cartouche-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        title.add_child(textButton('Clocks', 'cartouche-chrono-link', () => onOpenClocks(), 'Open GNOME Clocks'));
        this._presets = new St.BoxLayout({style_class: 'cartouche-chrono-presets'});
        this._stopwatchButton = new St.Button({style_class: 'cartouche-button cartouche-chrono-preset cartouche-chrono-start-stopwatch',
            can_focus: true, x_expand: true, accessible_name: 'Start a stopwatch'});
        const sw = new St.BoxLayout({style_class: 'cartouche-chrono-stopwatch-label', x_align: Clutter.ActorAlign.CENTER});
        sw.add_child(new St.Icon({gicon: STOPWATCH_ICON, style_class: 'cartouche-chrono-setup-icon', y_align: Clutter.ActorAlign.CENTER}));
        sw.add_child(new St.Label({text: 'Start stopwatch', y_align: Clutter.ActorAlign.CENTER}));
        this._stopwatchButton.child = sw;
        this._stopwatchButton.connect('clicked', () => chrono.startStopwatch());
        this._setup.add_child(title);
        this._setup.add_child(this._presets);
        this._setup.add_child(this._stopwatchButton);

        this.actor.add_child(this._timer.actor);
        this.actor.add_child(this._stopwatch.actor);
        this.actor.add_child(this._setup);
        this._presetKey = '';
        this._gone = false;
        this.actor.connect('destroy', () => (this._gone = true));
    }

    _fillPresets() {
        const presets = this._chrono.presets;
        const key = presets.join(',');
        if (key === this._presetKey)
            return;
        this._presetKey = key;
        this._presets.destroy_all_children();
        for (const seconds of presets) {
            const text = seconds % 60 ? formatChrono(seconds * 1000) : `${seconds / 60}m`;
            const b = textButton(text, 'cartouche-chrono-preset', () => this._chrono.startTimer(seconds),
                `Start a ${describeDuration(seconds)} timer`);
            b.x_expand = true;
            this._presets.add_child(b);
        }
    }

    /**
     * face: 'big' | 'slim'
     * setup: show the presets (asked for from the footer, or nothing is running)
     */
    layout({face, setup}) {
        const c = this._chrono;
        const slim = face === 'slim';
        this.actor.x_expand = slim;
        if (slim)
            this.actor.add_style_pseudo_class('slim');
        else
            this.actor.remove_style_pseudo_class('slim');
        this._timer.actor.visible = !!c.timer;
        this._stopwatch.actor.visible = !!c.stopwatch;
        this._timer.setSlim(slim);
        this._stopwatch.setSlim(slim);
        this._setup.visible = setup;
        if (setup)
            this._fillPresets();
        this._stopwatchButton.visible = !c.stopwatch;
        this.tick();
    }

    tick() {
        if (this._gone)
            return;
        if (this._timer.actor.visible)
            this._timer.update();
        if (this._stopwatch.actor.visible)
            this._stopwatch.update();
    }
}
