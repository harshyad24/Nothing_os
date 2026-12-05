#!/bin/sh
# Ubuntu Mac startup chime: wait for the speakers, tell the splash, play, finish the bar.
# Silence it without uninstalling:  sudo touch /etc/ubuntu-mac/no-chime
WAV=/usr/share/sounds/ubuntu-mac/startup.wav
# send "done" twice: once now, once after the graphics drivers have settled (a display hand-over
# can make the splash miss the first one)
done_bar() {
    plymouth update --status=ubuntu-mac-done 2>/dev/null; sleep 1.5
    plymouth update --status=ubuntu-mac-done 2>/dev/null; sleep 0.3
}
if [ -f /etc/ubuntu-mac/no-chime ]; then
    plymouth update --status=ubuntu-mac-chime 2>/dev/null; sleep 2.3; done_bar; exit 0
fi
# the sound card appears a few seconds into boot: wait for it (max 10 s)
dev=""; i=0
while [ $i -lt 50 ]; do
    dev=$(aplay -l 2>/dev/null | sed -n 's/^card \([0-9]*\):.* device \([0-9]*\):.*Analog.*/\1,\2/p' | head -n1)
    [ -n "$dev" ] && break
    sleep 0.2; i=$((i + 1))
done
if [ -z "$dev" ]; then             # no speakers: still finish the bar nicely
    plymouth update --status=ubuntu-mac-chime 2>/dev/null; sleep 2.3; done_bar; exit 0
fi
sleep 0.5                          # let udev restore the saved volume / mute state
plymouth update --status=ubuntu-mac-chime 2>/dev/null
aplay -q -D "plughw:$dev" "$WAV"
done_bar
