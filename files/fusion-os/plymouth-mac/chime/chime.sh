#!/bin/sh
# Ubuntu Mac boot splash driver: moves the bar in real time while the system boots
# (40 % -> creeping toward 90 %). The last stretch to 100 % comes from finish.sh, which gdm
# runs right before it takes the screen. Never holds up the boot.
# Startup sound: off while /etc/ubuntu-mac/no-chime exists.
WAV=/usr/share/sounds/ubuntu-mac/startup.wav

plymouth --ping 2>/dev/null || exit 0
plymouth update --status=ubuntu-mac-chime 2>/dev/null     # logo glow

if [ ! -f /etc/ubuntu-mac/no-chime ] && [ -f "$WAV" ]; then
    (   # wait for the speakers (max 10 s), then play
        i=0; dev=""
        while [ $i -lt 50 ]; do
            dev=$(aplay -l 2>/dev/null | sed -n 's/^card \([0-9]*\):.* device \([0-9]*\):.*Analog.*/\1,\2/p' | head -n1)
            [ -n "$dev" ] && break
            sleep 0.2; i=$((i + 1))
        done
        [ -n "$dev" ] && sleep 0.5 && aplay -q -D "plughw:$dev" "$WAV"
    ) &
fi

# 40 + 50 * (1 - e^(-t/2.5)) %, one step every 0.1 s, for at most 25 s or until the splash is gone
last=""
awk 'BEGIN { for (i = 1; i <= 250; i++) print int(40 + 50 * (1 - exp(-i / 25))) }' |
while read -r p; do
    plymouth --ping 2>/dev/null || break
    [ "$p" = "$last" ] || plymouth update --status=ubuntu-mac-p$p 2>/dev/null
    last=$p
    sleep 0.1
done
wait
