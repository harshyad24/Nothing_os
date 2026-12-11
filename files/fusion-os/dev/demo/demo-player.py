#!/usr/bin/env python3
"""Small MPRIS music player for the headless demo recording.

It really decodes and plays the files given on the command line, in real time,
into a silent sink (the headless session has no speakers). Cartouche and the
Nothing media widget see it exactly like any other MPRIS player.

    demo-player.py COVER.png "Title|Artist|Album|file" ...
"""
import sys
import gi
gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

IFACE = """
<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/><method name="Quit"/>
    <property name="CanQuit" type="b" access="read"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="HasTrackList" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
    <property name="SupportedUriSchemes" type="as" access="read"/>
    <property name="SupportedMimeTypes" type="as" access="read"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/><method name="Previous"/><method name="Pause"/>
    <method name="PlayPause"/><method name="Stop"/><method name="Play"/>
    <method name="Seek"><arg direction="in" name="Offset" type="x"/></method>
    <method name="SetPosition"><arg direction="in" name="TrackId" type="o"/><arg direction="in" name="Position" type="x"/></method>
    <method name="OpenUri"><arg direction="in" name="Uri" type="s"/></method>
    <signal name="Seeked"><arg name="Position" type="x"/></signal>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Rate" type="d" access="readwrite"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Volume" type="d" access="readwrite"/>
    <property name="Position" type="x" access="read"/>
    <property name="MinimumRate" type="d" access="read"/>
    <property name="MaximumRate" type="d" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <property name="CanControl" type="b" access="read"/>
  </interface>
</node>"""
ROOT, PLAYER, PATH = 'org.mpris.MediaPlayer2', 'org.mpris.MediaPlayer2.Player', '/org/mpris/MediaPlayer2'


class Player:
    def __init__(self, cover, tracks):
        self.cover = Gio.File.new_for_path(cover).get_uri()
        self.tracks = tracks
        self.index = 0
        self.status = 'Stopped'
        self.lengths = {}
        self.bin = Gst.ElementFactory.make('playbin', None)
        sink = Gst.ElementFactory.make('fakesink', None)
        sink.set_property('sync', True)  # real-time playback, silently
        self.bin.set_property('audio-sink', sink)
        self.bin.set_property('video-sink', Gst.ElementFactory.make('fakesink', None))
        bus = self.bin.get_bus()
        bus.add_signal_watch()
        bus.connect('message::eos', lambda *_: self.next())
        self.conn = None
        self.load(0)

    # --- playback
    def load(self, i):
        self.index = i % len(self.tracks)
        playing = self.status == 'Playing'
        self.bin.set_state(Gst.State.NULL)
        self.bin.set_property('uri', Gio.File.new_for_path(self.tracks[self.index][3]).get_uri())
        self.bin.set_state(Gst.State.PLAYING if playing else Gst.State.PAUSED)
        self.bin.get_state(2 * Gst.SECOND)
        ok, dur = self.bin.query_duration(Gst.Format.TIME)
        self.lengths[self.index] = dur // 1000 if ok else 0
        self.changed(Metadata=self.metadata())

    def set_status(self, s):
        self.status = s
        self.bin.set_state(Gst.State.PLAYING if s == 'Playing' else Gst.State.PAUSED)
        self.changed(PlaybackStatus=GLib.Variant('s', s))

    def next(self):
        self.load(self.index + 1)

    def previous(self):
        if self.position() > 3_000_000:
            self.seek_to(0)
        else:
            self.load(self.index - 1)

    def position(self):
        ok, pos = self.bin.query_position(Gst.Format.TIME)
        return pos // 1000 if ok else 0

    def seek_to(self, us):
        self.bin.seek_simple(Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT, max(0, us) * 1000)
        self.emit('Seeked', GLib.Variant('(x)', (max(0, us),)))

    def metadata(self):
        title, artist, album, _ = self.tracks[self.index]
        return GLib.Variant('a{sv}', {
            'mpris:trackid': GLib.Variant('o', f'/demo/track/{self.index}'),
            'mpris:length': GLib.Variant('x', self.lengths.get(self.index, 0)),
            'mpris:artUrl': GLib.Variant('s', self.cover),
            'xesam:title': GLib.Variant('s', title),
            'xesam:artist': GLib.Variant('as', [artist]),
            'xesam:album': GLib.Variant('s', album),
        })

    # --- D-Bus
    def props(self, iface):
        if iface == ROOT:
            return {'CanQuit': GLib.Variant('b', True), 'CanRaise': GLib.Variant('b', False),
                    'HasTrackList': GLib.Variant('b', False), 'Identity': GLib.Variant('s', 'Demo Player'),
                    'DesktopEntry': GLib.Variant('s', ''), 'SupportedUriSchemes': GLib.Variant('as', ['file']),
                    'SupportedMimeTypes': GLib.Variant('as', ['audio/flac'])}
        return {'PlaybackStatus': GLib.Variant('s', self.status), 'Rate': GLib.Variant('d', 1.0),
                'Metadata': self.metadata(), 'Volume': GLib.Variant('d', 1.0),
                'Position': GLib.Variant('x', self.position()),
                'MinimumRate': GLib.Variant('d', 1.0), 'MaximumRate': GLib.Variant('d', 1.0),
                'CanGoNext': GLib.Variant('b', True), 'CanGoPrevious': GLib.Variant('b', True),
                'CanPlay': GLib.Variant('b', True), 'CanPause': GLib.Variant('b', True),
                'CanSeek': GLib.Variant('b', True), 'CanControl': GLib.Variant('b', True)}

    def emit(self, name, args):
        if self.conn:
            self.conn.emit_signal(None, PATH, PLAYER, name, args)

    def changed(self, **kw):
        if self.conn:
            self.conn.emit_signal(None, PATH, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                                  GLib.Variant('(sa{sv}as)', (PLAYER, kw, [])))

    def on_call(self, conn, sender, path, iface, method, params, inv):
        if method == 'Play':
            self.set_status('Playing')
        elif method == 'Pause':
            self.set_status('Paused')
        elif method == 'PlayPause':
            self.set_status('Paused' if self.status == 'Playing' else 'Playing')
        elif method == 'Stop':
            self.seek_to(0); self.set_status('Paused')
        elif method == 'Next':
            self.next()
        elif method == 'Previous':
            self.previous()
        elif method == 'Seek':
            self.seek_to(self.position() + params.unpack()[0])
        elif method == 'SetPosition':
            self.seek_to(params.unpack()[1])
        elif method == 'Quit':
            loop.quit()
        inv.return_value(None)

    def on_get(self, conn, sender, path, iface, prop):
        return self.props(iface).get(prop)


Gst.init(None)
cover, specs = sys.argv[1], sys.argv[2:]
player = Player(cover, [s.split('|', 3) for s in specs])
node = Gio.DBusNodeInfo.new_for_xml(IFACE)


def on_bus(conn, name):
    player.conn = conn
    for iface in node.interfaces:
        conn.register_object(PATH, iface, player.on_call, player.on_get, None)


def on_name(conn, name):
    player.set_status('Playing')


Gio.bus_own_name(Gio.BusType.SESSION, 'org.mpris.MediaPlayer2.demo', Gio.BusNameOwnerFlags.NONE,
                 on_bus, on_name, None)
loop = GLib.MainLoop()
loop.run()
