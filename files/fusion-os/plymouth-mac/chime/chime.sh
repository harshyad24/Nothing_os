#!/bin/sh
# Ubuntu Mac startup chime: wait for the speakers, tell the splash, play, finish the bar.
# Silence it without uninstalling:  sudo touch /etc/ubuntu-mac/no-chime
WAV=/usr/share/sounds/ubuntu-mac/startup.wav
# real-time sweep: 23 steps over 2.3 s (the splash smooths between them)
sweep() {
    i=1
    while [ $i -le 23 ]; do
        sleep 0.1
        plymouth update --status=ubuntu-mac-p$((i * 100 / 23)) 2>/dev/null
        i=$((i + 1))
    done
}
# send "done" twice: once now, once after the graphics drivers have settled (a display hand-over
# can make the splash miss the first one)
done_bar() {
    plymouth update --status=ubuntu-mac-done 2>/dev/null; sleep 1.5
    plymouth update --status=ubuntu-mac-done 2>/dev/null; sleep 0.3
}
if [ -f /etc/ubuntu-mac/no-chime ]; then
    plymouth update --status=ubuntu-mac-chime 2>/dev/null; sweep; done_bar; exit 0
fi
# the sound card appears a few seconds into boot: wait for it (max 10 s)
dev=""; i=0
while [ $i -lt 50 ]; do
    dev=$(aplay -l 2>/dev/null | sed -n 's/^card \([0-9]*\):.* device \([0-9]*\):.*Analog.*/\1,\2/p' | head -n1)
    [ -n "$dev" ] && break
    sleep 0.2; i=$((i + 1))
done
if [ -z "$dev" ]; then             # no speakers: still finish the bar nicely
    plymouth update --status=ubuntu-mac-chime 2>/dev/null; sweep; done_bar; exit 0
fi
sleep 0.5                          # let udev restore the saved volume / mute state
plymouth update --status=ubuntu-mac-chime 2>/dev/null
sweep &
aplay -q -D "plughw:$dev" "$WAV"
wait
done_bar
