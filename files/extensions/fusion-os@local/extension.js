/* FUSION_OS — Quick Settings tiles: Storage, Wellbeing, GPU.
 * The tiles are thin: every number and every cleanup comes from ~/fusion-os/app (Python),
 * called through fusion_cli.py. Nothing is removed without the confirmation dialog. */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DotBar, destroySources, fmtBytes, openDetails, runCli, wrapped} from './common.js';
import {GpuToggle} from './gpu.js';
import {WellbeingTracker, WellbeingToggle} from './wellbeing.js';

const REFRESH_S = 120;

function diskNow() {
    try {
        const info = Gio.File.new_for_path(GLib.get_home_dir())
            .query_filesystem_info('filesystem::size,filesystem::free,filesystem::used', null);
        const size = info.get_attribute_uint64('filesystem::size');
        const free = info.get_attribute_uint64('filesystem::free');
        return {total: size, available: free, used: info.get_attribute_uint64('filesystem::used')};
    } catch {
        return null;
    }
}

/* ---- a cleanup row: title + detail on the left, size on the right ---- */
const RecItem = GObject.registerClass(
class RecItem extends PopupMenu.PopupBaseMenuItem {
    _init(rec) {
        super._init({style_class: 'fos-rec'});
        this.rec = rec;
        const box = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const title = new St.Label({text: rec.title});
        box.add_child(title);
        const detail = new St.Label({text: rec.level === 'advanced' ? `Admin · ${rec.detail}` : rec.detail,
            style_class: 'fos-detail'});
        detail.clutter_text.ellipsize = 3; // END
        box.add_child(detail);
        this.add_child(box);
        this.add_child(new St.Label({text: fmtBytes(rec.bytes), style_class: 'fos-size',
            y_align: Clutter.ActorAlign.CENTER}));
        this.label_actor = title;
    }
});

/* ---- confirmation dialog: shows exactly what will happen ---- */
const ConfirmDialog = GObject.registerClass(
class ConfirmDialog extends ModalDialog.ModalDialog {
    _init(entries, described, onConfirm) {
        super._init({styleClass: 'fos-dialog', destroyOnClose: true});
        const total = entries.reduce((s, e) => s + (e.bytes || 0), 0);
        const content = new Dialog.MessageDialogContent({
            title: `Clean up ${fmtBytes(total)}?`,
            description: 'These steps will run in order. You can cancel from the Storage tile while they run.',
        });
        const kinds = new Set();
        described.forEach((d, i) => {
            kinds.add(d.kind);
            const row = new St.BoxLayout({vertical: true, style_class: 'fos-confirm-row'});
            const tag = {trash: 'Moves to Trash', delete: 'Deletes permanently', system: 'Needs your password', external: 'Opens Steam'}[d.kind] ?? d.kind;
            row.add_child(wrapped(`${d.text}  ·  ${fmtBytes(entries[i].bytes)}`));
            row.add_child(new St.Label({text: tag, style_class: d.kind === 'trash' ? 'fos-detail' : 'fos-warn'}));
            if (d.command) {
                const cmd = new St.Label({text: d.command, style_class: 'fos-cmd'});
                cmd.clutter_text.line_wrap = true;
                row.add_child(cmd);
            }
            content.add_child(row);
        });
        if (kinds.has('delete'))
            content.add_child(wrapped('Caches and temporary files are rebuilt automatically by the apps that use them.', 'fos-detail'));
        this.contentLayout.add_child(content);
        this.setButtons([
            {label: 'Cancel', action: () => this.close(), key: Clutter.KEY_Escape},
            {label: 'Clean up', action: () => { this.close(); onConfirm(); }, default: true},
        ]);
    }
});

/* ------------------------------------------------------------------ */
const StorageToggle = GObject.registerClass(
class StorageToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'Storage', iconName: 'drive-harddisk-symbolic', toggleMode: false});
        this.menu.setHeader('drive-harddisk-symbolic', 'Storage', '');

        const barItem = new PopupMenu.PopupBaseMenuItem({reactive: false, style_class: 'fos-bar-item'});
        this._bar = new DotBar();
        barItem.add_child(this._bar);
        this.menu.addMenuItem(barItem);

        this._status = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._status.label.add_style_class_name('fos-detail');
        this.menu.addMenuItem(this._status);

        this._recSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._recSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Storage details', () => openDetails('storage'));

        this._data = null;
        this._fetchedAt = 0;
        this._task = null;          // running subprocess (scan or cleanup)
        this._cleaning = false;

        this.connect('clicked', () => this.menu.open());
        this.menu.connect('open-state-changed', (_m, open) => {
            if (open && !this._cleaning && GLib.get_monotonic_time() / 1e6 - this._fetchedAt > REFRESH_S)
                this._refresh();
        });
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._syncDisk();
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('destroy', () => {
            GLib.source_remove(this._timer);
            this._task?.proc.force_exit();
        });
        this._syncDisk();
        this._renderRecs();
    }

    _syncDisk() {
        const d = diskNow();
        if (!d)
            return;
        this.subtitle = `${fmtBytes(d.available)} free`;
        this.menu.setHeader('drive-harddisk-symbolic', 'Storage', `${fmtBytes(d.used)} used of ${fmtBytes(d.total)}`);
        this._bar.setFraction(d.used / d.total);
    }

    async _refresh() {
        if (this._task)
            return;
        this._status.label.text = 'Analysing…';
        this._status.visible = true;
        this._task = runCli('storage-quick');
        try {
            this._data = await this._task.promise;
            this._fetchedAt = GLib.get_monotonic_time() / 1e6;
        } catch (e) {
            this._status.label.text = `Could not analyse: ${e.message}`;
            this._task = null;
            return;
        }
        this._task = null;
        this._syncDisk();
        this._renderRecs();
    }

    _renderRecs() {
        this._recSection.removeAll();
        if (this._cleaning)
            return;
        if (!this._data) {
            this._status.visible = true;
            this._status.label.text = 'Open to analyse';
            return;
        }
        const recs = this._data.recommendations;
        const safe = recs.filter(r => r.level === 'safe');
        if (!recs.length) {
            this._status.label.text = 'Nothing to clean up';
            this._status.visible = true;
            return;
        }
        const safeTotal = safe.reduce((s, r) => s + r.bytes, 0);
        this._status.label.text = `${fmtBytes(recs.reduce((s, r) => s + r.bytes, 0))} can be recovered`;
        this._status.visible = true;
        if (safe.length > 1) {
            const all = this._recSection.addAction(`Clean all safe items · ${fmtBytes(safeTotal)}`,
                () => this._confirm(safe));
            all.add_style_class_name('fos-all');
        }
        for (const r of recs) {
            const item = new RecItem(r);
            item.connect('activate', () => this._confirm([r]));
            this._recSection.addMenuItem(item);
        }
        if (this._data.running_caches?.length) {
            const n = new PopupMenu.PopupMenuItem(`${this._data.running_caches.length} caches skipped: their apps are open`, {reactive: false});
            n.label.add_style_class_name('fos-detail');
            this._recSection.addMenuItem(n);
        }
    }

    async _confirm(recs) {
        Main.panel.closeQuickSettings?.();
        const entries = recs.map(r => ({action: r.action, bytes: r.bytes, label: r.title}));
        let described;
        try {
            described = (await runCli('storage-describe', JSON.stringify(entries.map(e => e.action))).promise).items;
        } catch (e) {
            Main.notify('Storage', `Could not prepare cleanup: ${e.message}`);
            return;
        }
        new ConfirmDialog(entries, described, () => this._clean(entries)).open();
    }

    async _clean(entries) {
        this._cleaning = true;
        this._recSection.removeAll();
        this._status.label.text = `Cleaning ${entries.length} item${entries.length > 1 ? 's' : ''}…`;
        const cancel = this._recSection.addAction('Cancel cleanup', () => {
            this._task?.proc.send_signal(15);
            cancel.label.text = 'Cancelling after the current step…';
        });
        this._task = runCli('storage-clean', JSON.stringify(entries.map(e => e.action)));
        let res;
        try {
            res = await this._task.promise;
        } catch (e) {
            Main.notify('Storage', `Cleanup stopped: ${e.message}`);
        }
        this._task = null;
        this._cleaning = false;
        if (res) {
            const failed = res.results.filter(r => r.status === 'failed' || r.status === 'skipped');
            const cancelled = res.results.filter(r => r.status === 'cancelled').length;
            let body = `Recovered ${fmtBytes(res.recovered)}`;
            if (res.moved_to_trash)
                body += ` · ${fmtBytes(res.moved_to_trash)} moved to the Trash`;
            if (cancelled)
                body += ` · ${cancelled} cancelled`;
            if (failed.length)
                body += ` · ${failed.length} not done (${failed[0].error ?? failed[0].status})`;
            Main.notify('Storage cleaned up', body);
        }
        this._fetchedAt = 0;
        this._data = null;
        this._syncDisk();
        this._refresh();
    }
});

const FusionIndicator = GObject.registerClass(
class FusionIndicator extends SystemIndicator {
    _init(tracker) {
        super._init();
        this.quickSettingsItems.push(new StorageToggle(), new WellbeingToggle(tracker), new GpuToggle());
    }
});

export default class FusionOsExtension extends Extension {
    enable() {
        this._tracker = new WellbeingTracker();
        this._indicator = new FusionIndicator(this._tracker);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.quickSettingsItems.forEach(i => i.destroy());
        this._indicator?.destroy();
        this._indicator = null;
        this._tracker?.destroy();     // flushes the running segment
        this._tracker = null;
        destroySources();
    }
}
