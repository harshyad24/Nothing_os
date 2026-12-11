# Demo recorder

Records the `Preview/Full Demo` video: your real extensions, theme, dock and settings run in a
headless GNOME Shell, and a script drives them with a virtual mouse (real hovers, clicks and
scrolls) while the shell's own screen recorder films at 30 fps.

    ./fetch-media.sh                      # once: public-domain music + cover for the player
    ./demo.sh demo.js /tmp/demo-out 180   # → /tmp/demo-out/demo.webm

- `demo.sh`: the sandbox. Settings are a read-only `dconf dump` copied into a private keyfile;
  your live settings, widgets config and Screen Time data are never written. The photo widget
  is pointed at `/usr/share/backgrounds` so no personal pictures end up in a public video.
- `wireplumber/`: a private WirePlumber with audio, Bluetooth and camera monitors off (the
  recorder needs one to link its video stream; it never touches your real devices).
- `demo-player.py`: a small MPRIS player that really plays the tracks (silently) so Cartouche
  and the media widget react as they would to any player.
- `demo.js`: the storyboard (music, timer + stopwatch, pop-up, smart stack, battery, paged
  Quick Settings, light/dark).
