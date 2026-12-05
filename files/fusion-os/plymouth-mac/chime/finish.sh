#!/bin/sh
# Run by gdm (ExecStartPre) just before it takes the screen: glide the splash bar to 100 %.
plymouth --ping 2>/dev/null || exit 0
plymouth update --status=ubuntu-mac-done 2>/dev/null
sleep 0.6      # let the glide reach 100 % before gdm freezes the splash
