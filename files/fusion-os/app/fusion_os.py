#!/usr/bin/env python3
"""FUSION_OS — native window around the HTML/CSS/JS interface.

GTK4 + WebKitGTK 6.0 when its typelib is installed, otherwise GTK3 + WebKit2GTK 4.1
(already on Ubuntu 26.04).  The page talks to Python through one message handler:

  JS  -> Python : webkit.messageHandlers.fusion.postMessage(JSON {id, method, params})
  Python -> JS  : window.__fusionReply({id, ok, data|error})  /  window.__fusionEvent(name, data)

Each call runs in a worker thread; long tasks get an `emit` callback for progress
and a `cancel` check (JS calls `fusion.cancel` with the same id).
"""
import json
import os
import sys
import threading
import traceback
from pathlib import Path

import gi

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

try:
    gi.require_version('WebKit', '6.0')
    gi.require_version('Gtk', '4.0')
    from gi.repository import Gtk, WebKit
    GTK4 = True
except (ValueError, ImportError):
    gi.require_version('WebKit2', '4.1')
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gtk
    from gi.repository import WebKit2 as WebKit
    GTK4 = False
from gi.repository import Gio, GLib  # noqa: E402

from backend import gpu, storage, wellbeing  # noqa: E402

API = {}
API.update(storage.API)
API.update(wellbeing.API)
API.update(gpu.API)
APP_ID = 'os.fusion.Suite'


class Bridge:
    def __init__(self, view):
        self.view = view
        self.cancelled = set()
        self.lock = threading.Lock()

    def _js(self, script):
        def run():
            if hasattr(self.view, 'evaluate_javascript'):
                self.view.evaluate_javascript(script, -1, None, None, None, None, None)
            else:
                self.view.run_javascript(script, None, None, None)
            return GLib.SOURCE_REMOVE
        GLib.idle_add(run)

    def reply(self, cid, ok, payload):
        msg = {'id': cid, 'ok': ok, ('data' if ok else 'error'): payload}
        self._js(f'window.__fusionReply({json.dumps(msg, default=str)})')

    def event(self, name, data):
        self._js(f'window.__fusionEvent({json.dumps(name)}, {json.dumps(data, default=str)})')

    def on_message(self, raw):
        try:
            msg = json.loads(raw)
        except ValueError:
            return
        cid, method, params = msg.get('id'), msg.get('method'), msg.get('params') or {}
        if method == 'fusion.cancel':
            with self.lock:
                self.cancelled.add(params.get('task'))
            self.reply(cid, True, True)
            return
        fn = API.get(method)
        if not fn:
            self.reply(cid, False, f'unknown method {method}')
            return

        def work():
            try:
                kwargs = dict(params)
                if method in LONG_TASKS:
                    kwargs['emit'] = self.event
                    kwargs['cancel'] = lambda: cid in self.cancelled
                self.reply(cid, True, fn(**kwargs))
            except storage.Cancelled:
                self.reply(cid, False, 'cancelled')
            except Exception as e:  # noqa: BLE001 — surfaced in the UI
                traceback.print_exc()
                self.reply(cid, False, str(e))
            finally:
                with self.lock:
                    self.cancelled.discard(cid)
        threading.Thread(target=work, daemon=True).start()


LONG_TASKS = {'storage.overview', 'storage.duplicates', 'storage.applications', 'storage.leftovers',
              'storage.cleanup'}


def _message_text(value):
    # WebKit2 4.1 passes JavascriptResult, WebKit 6.0 passes a JSC value
    if hasattr(value, 'get_js_value'):
        value = value.get_js_value()
    return value.to_string()


def build_view():
    ucm = WebKit.UserContentManager()
    view = WebKit.WebView(user_content_manager=ucm) if GTK4 else WebKit.WebView.new_with_user_content_manager(ucm)
    bridge = Bridge(view)
    ucm.register_script_message_handler('fusion', None) if GTK4 else ucm.register_script_message_handler('fusion')
    ucm.connect('script-message-received::fusion', lambda _m, v: bridge.on_message(_message_text(v)))
    s = view.get_settings()
    s.set_enable_developer_extras(bool(os.environ.get('FUSION_DEBUG')))
    s.set_allow_file_access_from_file_urls(True)
    if hasattr(s, 'set_enable_back_forward_navigation_gestures'):
        s.set_enable_back_forward_navigation_gestures(False)
    if not os.environ.get('FUSION_DEBUG'):
        view.connect('context-menu', lambda *a: True)
    view.set_background_color(_black())
    page = os.environ.get('FUSION_PAGE', 'storage')
    view.load_uri((HERE / 'ui' / 'index.html').as_uri() + f'#{page}')
    return view


def _black():
    gi.require_version('Gdk', '4.0' if GTK4 else '3.0')
    from gi.repository import Gdk
    c = Gdk.RGBA()
    c.parse('#000000')
    return c


def main():
    app = Gtk.Application(application_id=APP_ID, flags=Gio.ApplicationFlags.NON_UNIQUE)

    def activate(app):
        settings = Gtk.Settings.get_default()
        if settings:
            settings.set_property('gtk-application-prefer-dark-theme', True)
        win = Gtk.ApplicationWindow(application=app, title='FUSION_OS')
        win.set_default_size(1240, 820)
        view = build_view()
        if GTK4:
            win.set_child(view)
            win.present()
        else:
            win.set_icon_name('drive-harddisk')
            win.add(view)
            win.show_all()

    app.connect('activate', activate)
    return app.run(None)


if __name__ == '__main__':
    sys.exit(main())
