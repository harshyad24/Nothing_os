/* FUSION_OS shared helpers for the Quick Settings tiles. */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

export const APP_DIR = GLib.build_filenamev([GLib.get_home_dir(), 'fusion-os', 'app']);
export const CLI = GLib.build_filenamev([APP_DIR, 'fusion_cli.py']);

export function fmtBytes(b) {
    if (!b || b < 1)
        return '0 B';
    const u = ['B', 'kB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1000)));
    const v = b / 1000 ** i;
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2)} ${u[i]}`;
}

export function fmtDuration(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
    if (h)
        return m ? `${h} h ${m} m` : `${h} h`;
    if (m)
        return `${m} m`;
    return sec ? '< 1 m' : '0 m';
}

/* Run a command; resolves with its stdout. */
export function runProc(argv, input = null) {
    const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE |
        (input !== null ? Gio.SubprocessFlags.STDIN_PIPE : 0);
    const proc = Gio.Subprocess.new(argv, flags);
    const promise = new Promise((resolve, reject) => {
        proc.communicate_utf8_async(input, null, (p, res) => {
            try {
                const [, out, err] = p.communicate_utf8_finish(res);
                if (!p.get_successful() && !out)
                    reject(new Error((err || 'failed').trim()));
                else
                    resolve(out ?? '');
            } catch (e) {
                reject(e);
            }
        });
    });
    return {promise, proc};
}

/* Run fusion_cli.py; resolves with parsed JSON. */
export function runCli(args, input = null) {
    const r = runProc(['python3', CLI, ...[].concat(args)], input);
    return {
        proc: r.proc,
        promise: r.promise.then(out => {
            const data = JSON.parse(out || '{}');
            if (data.error)
                throw new Error(data.error);
            return data;
        }),
    };
}

export function readFile(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
    } catch {
        return null;
    }
}

export function openDetails(page) {
    Main.panel.closeQuickSettings?.();
    try {
        Gio.Subprocess.new(['env', `FUSION_PAGE=${page}`, 'python3', GLib.build_filenamev([APP_DIR, 'fusion_os.py'])],
            Gio.SubprocessFlags.NONE);
    } catch (e) {
        Main.notify('FUSION_OS', `Could not open details: ${e.message}`);
    }
}

export function wrapped(text, style_class = null) {
    const l = new St.Label({text, style_class});
    l.clutter_text.line_wrap = true;
    l.clutter_text.ellipsize = 0;
    return l;
}

/* One notification source per area, created on first use. */
const sources = new Map();
export function notify(area, iconName, title, body, actions = []) {
    let source = sources.get(area);
    if (!source) {
        source = new MessageTray.Source({title: area, iconName});
        source.connect('destroy', () => sources.delete(area));
        Main.messageTray.add(source);
        sources.set(area, source);
    }
    const n = new MessageTray.Notification({source, title, body});
    for (const [label, fn] of actions)
        n.addAction(label, fn);
    source.addNotification(n);
    return n;
}
export function destroySources() {
    for (const s of sources.values())
        s.destroy();
    sources.clear();
}

/* Dot-matrix bar: the prototype's dot language laid out in a line. */
export const DotBar = GObject.registerClass(
class DotBar extends St.DrawingArea {
    _init(params = {}) {
        super._init({style_class: 'fos-dotbar', x_expand: true, height: params.height ?? 14});
        this.fraction = 0;
        this.marker = null;     // optional limit marker (0..1)
        this.step = params.step ?? 9;
        this.radius = params.radius ?? 2.2;
        this.connect('repaint', () => this._draw());
    }

    setFraction(f, marker = null) {
        this.fraction = Math.max(0, Math.min(1, f));
        this.marker = marker;
        this.queue_repaint();
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const step = this.step, r = this.radius;
        const n = Math.max(1, Math.floor((w - 2 * r) / step) + 1);
        const filled = Math.round(this.fraction * n);
        const mark = this.marker === null ? -1 : Math.min(n - 1, Math.round(this.marker * (n - 1)));
        const fg = this.get_theme_node().get_foreground_color();
        for (let i = 0; i < n; i++) {
            const on = i < filled;
            if (i === mark)
                cr.setSourceRGBA(0.843, 0.098, 0.129, 1);     // #D71921: the limit
            else
                cr.setSourceRGBA(fg.red / 255, fg.green / 255, fg.blue / 255, on ? 0.95 : 0.18);
            cr.arc(r + i * step, h / 2, on || i === mark ? r + 0.4 : r - 0.6, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }
});
