/* FUSION_OS · GPU: Intel + NVIDIA PRIME status, per-app RTX choice, profiles.
 * Reads sysfs; asks nvidia-smi only while the RTX is already awake (never wakes it).
 * Per-app choices and profiles go through backend/gpu.py (fusion_cli.py). */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {DotBar, notify, openDetails, readFile, runCli, runProc} from './common.js';

const ICON = 'computer-chip-symbolic';
const PROFILE_ORDER = [
    ['battery', 'Battery', 'power-profile-power-saver-symbolic'],
    ['balanced', 'Balanced', 'power-profile-balanced-symbolic'],
    ['performance', 'Performance', 'power-profile-performance-symbolic'],
];

function findCards() {
    const cards = {};
    for (let i = 0; i < 8; i++) {
        const dev = `/sys/class/drm/card${i}/device`;
        const v = readFile(`${dev}/vendor`);
        if (v === '0x10de')
            cards.nvidia = {card: `card${i}`, dev};
        else if (v === '0x8086')
            cards.intel = {card: `card${i}`, dev};
    }
    return cards;
}

function connectedOutputs(card) {
    const out = [];
    try {
        const en = listDir('/sys/class/drm');
        for (const name of en) {
            if (name.startsWith(`${card}-`) && readFile(`/sys/class/drm/${name}/status`) === 'connected')
                out.push(name.slice(card.length + 1));
        }
    } catch {}
    return out;
}

function listDir(path) {
    const names = [];
    const dir = GLib.Dir.open(path, 0);
    let n;
    while ((n = dir.read_name()) !== null)
        names.push(n);
    dir.close();
    return names;
}

function parseSmi(xml) {
    const g = (re, s = xml) => s.match(re)?.[1];
    const num = (re, s = xml) => {
        const v = parseFloat(g(re, s));
        return Number.isFinite(v) ? v : null;
    };
    const procs = [];
    for (const m of xml.matchAll(/<process_info>([\s\S]*?)<\/process_info>/g)) {
        procs.push({
            pid: num(/<pid>(\d+)<\/pid>/, m[1]),
            type: g(/<type>(.*?)<\/type>/, m[1]),
            name: (g(/<process_name>(.*?)<\/process_name>/, m[1]) ?? '').split('/').pop(),
            mem: num(/<used_memory>([\d.]+)/, m[1]),
        });
    }
    return {
        name: g(/<product_name>(.*?)<\/product_name>/),
        temp: num(/<gpu_temp>([\d.]+)/),
        util: num(/<gpu_util>([\d.]+)/),
        memUsed: num(/<fb_memory_usage>\s*<total>[\d.]+ MiB<\/total>\s*(?:<reserved>[\d.]+ MiB<\/reserved>\s*)?<used>([\d.]+)/),
        memTotal: num(/<fb_memory_usage>\s*<total>([\d.]+)/),
        power: num(/<(?:instant_)?power_draw>([\d.]+)/),
        clock: num(/<clocks>\s*<graphics_clock>([\d.]+)/),
        pstate: g(/<performance_state>(.*?)<\/performance_state>/),
        procs,
    };
}

const InfoItem = GObject.registerClass(
class InfoItem extends PopupMenu.PopupBaseMenuItem {
    _init(title) {
        super._init({reactive: false, style_class: 'fos-gpu-row'});
        const col = new St.BoxLayout({vertical: true, x_expand: true});
        const top = new St.BoxLayout({x_expand: true});
        this.title = new St.Label({text: title, x_expand: true});
        this.value = new St.Label({style_class: 'fos-size', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this.title);
        top.add_child(this.value);
        this.detail = new St.Label({style_class: 'fos-detail'});
        this.detail.clutter_text.line_wrap = true;
        this.bar = new DotBar({height: 10, step: 7, radius: 1.8});
        col.add_child(top);
        col.add_child(this.detail);
        col.add_child(this.bar);
        this.add_child(col);
    }
});

export const GpuToggle = GObject.registerClass(
class GpuToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'GPU', iconName: ICON, toggleMode: false});
        this._cards = findCards();
        this.menu.setHeader(ICON, 'Graphics', 'Intel UHD 630 + NVIDIA RTX (PRIME)');

        this._intel = new InfoItem('Intel UHD Graphics');
        this._nv = new InfoItem('NVIDIA RTX');
        this.menu.addMenuItem(this._intel);
        this.menu.addMenuItem(this._nv);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Profile'));
        this._profileItems = PROFILE_ORDER.map(([id, label, icon]) => {
            const it = this.menu.addAction(label, () => this._setProfile(id), icon);
            it.profile = id;
            return it;
        });
        this._profileNote = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._profileNote.label.add_style_class_name('fos-detail');
        this._profileNote.label.clutter_text.line_wrap = true;
        this.menu.addMenuItem(this._profileNote);

        this._appsMenu = new PopupMenu.PopupSubMenuMenuItem('Apps on the RTX', true);
        this._appsMenu.icon.icon_name = 'view-app-grid-symbolic';
        this.menu.addMenuItem(this._appsMenu);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('GPU details & app choices', () => openDetails('gpu'));

        this.connect('clicked', () => this.menu.open());
        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._poll();
                this._loadApps();
                this._live = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => {
                    this._poll();
                    return GLib.SOURCE_CONTINUE;
                });
            } else if (this._live) {
                GLib.source_remove(this._live);
                this._live = 0;
            }
        });
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 15, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('destroy', () => {
            GLib.source_remove(this._tick);
            if (this._live)
                GLib.source_remove(this._live);
        });
        this._profile = null;
        this._poll();
        this._loadApps();
    }

    async _poll() {
        if (this._polling)
            return;
        this._polling = true;
        try {
            this._pollIntel();
            await this._pollNvidia();
        } catch (e) {
            log(`FUSION_OS gpu: ${e.message}`);
        }
        this._polling = false;
    }

    _pollIntel() {
        const c = this._cards.intel;
        if (!c) {
            this._intel.visible = false;
            return;
        }
        const base = `/sys/class/drm/${c.card}`;
        const cur = parseInt(readFile(`${base}/gt_act_freq_mhz`) ?? readFile(`${base}/gt_cur_freq_mhz`));
        const max = parseInt(readFile(`${base}/gt_RP0_freq_mhz`));
        this._intel.value.text = Number.isFinite(cur) ? `${cur} MHz` : '';
        this._intel.detail.text = 'Draws the desktop and every app by default';
        this._intel.bar.setFraction(max ? cur / max : 0);
    }

    async _pollNvidia() {
        const c = this._cards.nvidia;
        if (!c) {
            this._nv.visible = false;
            this.subtitle = 'Intel only';
            return;
        }
        const runtime = readFile(`${c.dev}/power/runtime_status`);
        const outs = connectedOutputs(c.card);
        if (runtime !== 'active') {
            this.checked = false;
            this.subtitle = 'RTX asleep';
            this._nv.value.text = 'Asleep';
            this._nv.detail.text = 'Powered off: saves battery. It wakes up when an app asks for it.';
            this._nv.bar.setFraction(0);
            this._nvStats = null;
            return;
        }
        this.checked = true;
        let s = null;
        try {
            s = parseSmi(await runProc(['nvidia-smi', '-q', '-x']).promise);
        } catch {}
        this._nvStats = s;
        if (!s) {
            this.subtitle = 'RTX on';
            this._nv.value.text = 'On';
            this._nv.detail.text = 'nvidia-smi did not answer';
            return;
        }
        const temp = s.temp !== null ? `${Math.round(s.temp)}°` : '';
        this.subtitle = `RTX ${temp} · ${Math.round(s.util ?? 0)} %`;
        this._nv.value.text = [temp && `${temp}C`, s.util !== null && `${Math.round(s.util)} %`, s.power !== null && `${s.power.toFixed(1)} W`].filter(Boolean).join(' · ');
        const apps = s.procs.filter(p => !['gnome-shell', 'Xwayland'].includes(p.name));
        const why = [];
        if (outs.length)
            why.push(`screen on ${outs.join(', ')} (wired to the RTX)`);
        if (apps.length)
            why.push(apps.map(p => `${p.name}${p.type === 'C' ? ' (compute)' : ''}`).join(', '));
        else if (s.procs.some(p => p.name === 'gnome-shell'))
            why.push('GNOME Shell keeps it open');
        const mem = s.memUsed !== null && s.memTotal ? `VRAM ${Math.round(s.memUsed)} / ${Math.round(s.memTotal)} MiB` : '';
        this._nv.detail.text = [mem, s.pstate, why.length ? `Awake: ${why.join('; ')}` : ''].filter(Boolean).join(' · ');
        this._nv.bar.setFraction((s.util ?? 0) / 100);
    }

    async _loadApps() {
        try {
            const d = await runCli('gpu-apps').promise;
            this._profile = d.profile;
            this._power = d.power_profile;
            this._syncProfile();
            const on = d.apps.filter(a => a.effective === 'discrete');
            this._appsMenu.label.text = `Apps on the RTX · ${on.length}`;
            this._appsMenu.menu.removeAll();
            for (const a of on) {
                const app = Shell.AppSystem.get_default().lookup_app(a.id);
                const it = new PopupMenu.PopupImageMenuItem(a.name + (a.choice === 'default' ? '  · app default' : ''),
                    app?.get_icon() ?? 'application-x-executable-symbolic');
                it.connect('activate', () => openDetails('gpu'));
                this._appsMenu.menu.addMenuItem(it);
            }
            if (!on.length)
                this._appsMenu.menu.addAction('None: choose apps in GPU details', () => openDetails('gpu'));
        } catch (e) {
            this._appsMenu.label.text = 'Apps on the RTX: unavailable';
            log(`FUSION_OS gpu apps: ${e.message}`);
        }
    }

    _syncProfile() {
        for (const it of this._profileItems)
            it.setOrnament(it.profile === this._profile ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._profileNote.label.text = {
            battery: 'Your RTX app choices are paused so the RTX can sleep. Power mode: Power Saver.',
            balanced: 'Apps you chose use the RTX; everything else uses Intel. Power mode: Balanced.',
            performance: 'Your RTX choices plus the Performance power mode (more heat and fan noise).',
        }[this._profile] ?? '';
        const expect = {battery: 'power-saver', balanced: 'balanced', performance: 'performance'}[this._profile];
        if (this._power && expect && this._power !== expect)
            this._profileNote.label.text += ` Power Mode was since changed to ${this._power.replace('-', ' ')}.`;
    }

    async _setProfile(id) {
        try {
            const r = await runCli(['gpu-profile', id]).promise;
            this._profile = r.profile;
            this._power = r.power_profile;
            this._syncProfile();
            this._loadApps();
            notify('GPU', ICON, `GPU profile: ${PROFILE_ORDER.find(p => p[0] === id)[1]}`,
                r.errors.length ? r.errors.join('\n') : r.note);
        } catch (e) {
            notify('GPU', ICON, 'Could not change the GPU profile', e.message);
        }
    }
});

