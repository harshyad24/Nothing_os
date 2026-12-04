#!/usr/bin/env python3
"""FUSION_OS command-line entry used by the GNOME Shell extension (fusion-os@local).

  fusion_cli.py storage-quick            -> JSON: disk totals + cleanup recommendations
  fusion_cli.py storage-describe < JSON  -> JSON: what each action does / exact command
  fusion_cli.py storage-clean    < JSON  -> JSON: cleanup result (SIGTERM = cancel)
  fusion_cli.py wellbeing-daemon         -> line protocol on stdin/stdout (see backend/wellbeing.py)
  fusion_cli.py gpu-status | gpu-apps
  fusion_cli.py gpu-set-app APP_ID MODE  /  gpu-profile NAME

Output is always one JSON object on stdout; errors are {"error": "..."}.
"""
import json
import signal
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backend import gpu, storage, wellbeing  # noqa: E402

_stop = False


def _on_term(*_):
    global _stop
    _stop = True


def main():
    signal.signal(signal.SIGTERM, _on_term)
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    try:
        if cmd == 'storage-quick':
            o = storage.overview()
            out = {'disk': o['disk'],
                   'recommendations': [r for r in o['recommendations'] if r['level'] != 'review'],
                   'review': [r for r in o['recommendations'] if r['level'] == 'review'],
                   'running_caches': [c['name'] for c in o['caches'] if c['running']],
                   'stats': o['stats']}
        elif cmd == 'storage-describe':
            out = {'items': [storage.describe(a) for a in json.load(sys.stdin)]}
        elif cmd == 'storage-clean':
            out = storage.cleanup(json.load(sys.stdin), cancel=lambda: _stop)
        elif cmd == 'wellbeing-daemon':
            wellbeing.daemon()
            return
        elif cmd == 'wellbeing-widget':
            # what the desktop widget shows: today's total, per-hour minutes, top apps, vs the weekly average
            t = wellbeing.day_detail()
            w = wellbeing.week()
            out = {'total': t['total'], 'hours': t['hours'], 'apps': t['apps'][:4],
                   'average': w['average'], 'tracking': t['tracking'], 'limits': t['limits']}
        elif cmd == 'gpu-status':
            out = gpu.status()
        elif cmd == 'gpu-apps':
            out = gpu.apps()
        elif cmd == 'gpu-set-app':
            out = gpu.set_app_gpu(sys.argv[2], sys.argv[3])
        elif cmd == 'gpu-profile':
            out = gpu.set_profile(sys.argv[2])
        else:
            out = {'error': f'unknown command {cmd!r}'}
    except Exception as e:  # noqa: BLE001 — reported to the shell
        out = {'error': str(e)}
    json.dump(out, sys.stdout, default=str)


if __name__ == '__main__':
    main()
