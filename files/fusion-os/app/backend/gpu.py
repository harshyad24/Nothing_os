"""FUSION_OS · NVIDIA GPU Manager backend.

Works with what Ubuntu already provides; the NVIDIA driver and its configuration are never touched.
 - PRIME render offload per app uses the freedesktop key `PrefersNonDefaultGPU` that GNOME
   honours through switcheroo-control (same as right-click "Launch using Discrete Graphics Card").
   A per-app choice is a copy of the app's .desktop file in ~/.local/share/applications marked
   `X-Fusion-GPU=managed`; only files with that mark are ever rewritten or removed.
 - Profiles combine those choices with power-profiles-daemon (powerprofilesctl).
 - Statistics come from sysfs and nvidia-smi. nvidia-smi is only called while the RTX is
   already awake, so reading stats never wakes it up.

Offload moves an app's OpenGL/Vulkan *rendering* to the RTX. It does not make an app use CUDA,
NVENC or OpenCL; apps that support those pick the GPU in their own settings.
"""
import json
import os
import re
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

HOME = Path.home()
USER_APPS = HOME / '.local/share/applications'
CONFIG = Path(os.environ.get('XDG_CONFIG_HOME', HOME / '.config')) / 'fusion-os/gpu.json'
BACKUP = HOME / 'fusion-os/backups/applications'
SYSTEM_APP_DIRS = ['/usr/share/applications', '/usr/local/share/applications', '/var/lib/snapd/desktop/applications',
                   '/var/lib/flatpak/exports/share/applications', str(HOME / '.local/share/flatpak/exports/share/applications')]
MARK = 'X-Fusion-GPU'
PROFILES = {
    'battery': {'label': 'Battery', 'power': 'power-saver',
                'text': 'Your RTX choices are paused (apps keep their own defaults) so the RTX can stay asleep.'},
    'balanced': {'label': 'Balanced', 'power': 'balanced', 'text': 'Apps you put on the RTX use it; everything else uses Intel.'},
    'performance': {'label': 'Performance', 'power': 'performance',
                    'text': 'Your RTX choices, plus the system Performance power mode (more heat and fan noise).'},
}

# Apps known to offer GPU *compute* (CUDA / NVENC / OpenCL) in their own settings, by Exec basename.
COMPUTE_APPS = {
    'blender': 'Cycles can render with CUDA/OptiX: Preferences › System',
    'resolve': 'Uses CUDA for decoding, effects and export',
    'obs': 'NVENC hardware encoding: Settings › Output',
    'ghb': 'NVENC video encoding in the Video tab', 'handbrake': 'NVENC video encoding in the Video tab',
    'kdenlive': 'NVENC rendering profiles', 'darktable': 'OpenCL processing: Preferences › Processing',
    'shotcut': 'NVENC export in the Export panel', 'gimp': 'OpenCL for some filters (limited)',
}


def _run(argv, timeout=10):
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, '', str(e)


def _read(path):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return None


# ------------------------------------------------------------------ status --
def _gpus_sysfs():
    out = []
    for card in sorted(Path('/sys/class/drm').glob('card[0-9]')):
        dev = card / 'device'
        vendor = _read(dev / 'vendor')
        if not vendor:
            continue
        conns = [c.name.split('-', 1)[1] for c in Path('/sys/class/drm').glob(card.name + '-*')]
        connected = [c for c in conns if _read(f'/sys/class/drm/{card.name}-{c}/status') == 'connected']
        out.append({'card': card.name, 'vendor': {'0x10de': 'nvidia', '0x8086': 'intel', '0x1002': 'amd'}.get(vendor, vendor),
                    'pci': os.path.basename(os.path.realpath(dev)), 'runtime': _read(dev / 'power/runtime_status'),
                    'outputs': conns, 'connected_outputs': connected})
    return out


def _switcheroo():
    rc, out, _ = _run(['gdbus', 'call', '--system', '--dest', 'net.hadess.SwitcherooControl', '--object-path',
                       '/net/hadess/SwitcherooControl', '--method', 'org.freedesktop.DBus.Properties.Get',
                       'net.hadess.SwitcherooControl', 'HasDualGpu'])
    return rc == 0 and 'true' in out


def nvidia_stats():
    """Live RTX numbers, or None when the RTX is asleep (it is not woken up to ask)."""
    nv = next((g for g in _gpus_sysfs() if g['vendor'] == 'nvidia'), None)
    if not nv or nv['runtime'] != 'active' or not shutil.which('nvidia-smi'):
        return None
    rc, out, _ = _run(['nvidia-smi', '-q', '-x'])
    if rc:
        return None
    r = ET.fromstring(out).find('gpu')

    def num(path):
        v = r.findtext(path) or ''
        m = re.match(r'[\d.]+', v.strip())
        return float(m.group()) if m else None
    procs = [{'pid': int(p.findtext('pid')), 'type': {'G': 'graphics', 'C': 'compute', 'C+G': 'both'}.get(p.findtext('type'), p.findtext('type')),
              'name': os.path.basename(p.findtext('process_name') or ''), 'path': p.findtext('process_name'),
              'memory_mib': num_from(p.findtext('used_memory'))}
             for p in r.iter('process_info')]
    return {'name': r.findtext('product_name'), 'driver': ET.fromstring(out).findtext('driver_version'),
            'temp': num('temperature/gpu_temp'), 'util': num('utilization/gpu_util'), 'mem_util': num('utilization/memory_util'),
            'mem_used': num('fb_memory_usage/used'), 'mem_total': num('fb_memory_usage/total'),
            'power': num('gpu_power_readings/instant_power_draw') or num('gpu_power_readings/power_draw') or num('power_readings/power_draw'),
            'power_limit': num('gpu_power_readings/current_power_limit') or num('power_readings/power_limit'),
            'clock': num('clocks/graphics_clock'), 'clock_max': num('max_clocks/graphics_clock'),
            'pstate': r.findtext('performance_state'), 'fan': r.findtext('fan_speed'), 'processes': procs}


def num_from(s):
    m = re.match(r'[\d.]+', (s or '').strip())
    return float(m.group()) if m else None


def _power_profile():
    rc, out, _ = _run(['powerprofilesctl', 'get'])
    return out.strip() if rc == 0 else None


def status(**_):
    gpus = _gpus_sysfs()
    nv = next((g for g in gpus if g['vendor'] == 'nvidia'), None)
    intel = next((g for g in gpus if g['vendor'] == 'intel'), None)
    pm = None
    if nv:
        txt = _read(f"/proc/driver/nvidia/gpus/{nv['pci']}/power") or ''
        m = re.search(r'Runtime D3 status:\s*(.+)', txt)
        pm = m.group(1).strip() if m else None
    rc, prime, _ = _run(['prime-select', 'query'])
    intel_freq = None
    if intel:
        c = f"/sys/class/drm/{intel['card']}"
        cur, mx = _read(f'{c}/gt_act_freq_mhz') or _read(f'{c}/gt_cur_freq_mhz'), _read(f'{c}/gt_RP0_freq_mhz')
        if cur and mx:
            intel_freq = {'cur': int(cur), 'max': int(mx)}
    cfg = _config()
    stats = nvidia_stats()
    awake_reasons = []
    if nv and nv['connected_outputs']:
        awake_reasons.append(f"a screen is connected to {', '.join(nv['connected_outputs'])}, which is wired to the RTX")
    if stats:
        others = [p for p in stats['processes'] if p['name'] not in ('gnome-shell', 'Xwayland')]
        if others:
            awake_reasons.append('apps are rendering on it')
        elif any(p['name'] == 'gnome-shell' for p in stats['processes']):
            awake_reasons.append('GNOME Shell holds it open (normal while an external screen is or was attached)')
    return {'gpus': gpus, 'dual': _switcheroo(), 'prime_mode': prime.strip() if rc == 0 else None,
            'runtime_pm': pm, 'nvidia': stats, 'nvidia_runtime': nv['runtime'] if nv else None,
            'intel_freq': intel_freq, 'power_profile': _power_profile(), 'profile': cfg.get('profile', 'balanced'),
            'profiles': PROFILES, 'awake_reasons': awake_reasons}


# ------------------------------------------------------------------ desktop files
def _parse(path):
    keys, section = {}, None
    try:
        for line in open(path, errors='ignore'):
            s = line.strip()
            if s.startswith('['):
                section = s
                continue
            if section == '[Desktop Entry]' and '=' in s and not s.startswith('#'):
                k, v = s.split('=', 1)
                keys.setdefault(k.strip(), v.strip())
    except OSError:
        return None
    return keys


def _set_key(text, key, value):
    """Set key=value inside [Desktop Entry] only (other actions keep their own sections)."""
    out, section, done = [], None, False
    lines = text.splitlines()
    for i, line in enumerate(lines):
        s = line.strip()
        if s.startswith('['):
            if section == '[Desktop Entry]' and not done and value is not None:
                out.append(f'{key}={value}')
                done = True
            section = s
        elif section == '[Desktop Entry]' and s.split('=', 1)[0].strip() == key:
            if value is not None and not done:
                out.append(f'{key}={value}')
                done = True
            continue
        out.append(line)
    if section == '[Desktop Entry]' and not done and value is not None:
        out.append(f'{key}={value}')
    return '\n'.join(out) + '\n'


def _system_entry(app_id):
    for d in SYSTEM_APP_DIRS:
        p = Path(d) / app_id
        if p.is_file():
            return p
    return None


def _config():
    try:
        return json.loads(CONFIG.read_text())
    except (OSError, ValueError):
        # never chosen here: start from the system's current power mode
        power = _power_profile()
        guess = {'power-saver': 'battery', 'performance': 'performance'}.get(power, 'balanced')
        return {'profile': guess, 'apps': {}}


def _save_config(cfg):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG.with_suffix('.tmp')
    tmp.write_text(json.dumps(cfg, indent=1))
    tmp.replace(CONFIG)


def _bool(v):
    return str(v).lower() == 'true'


def _hint(keys):
    cats = set((keys.get('Categories') or '').split(';'))
    if cats & {'Game', '3DGraphics'}:
        return 'benefits', 'Games and 3D apps render faster on the RTX'
    if cats & {'AudioVideoEditing', 'RasterGraphics', 'VectorGraphics', 'Photography', 'Video'} and \
            not cats & {'Viewer', 'Scanning', 'Office', 'Player'}:
        return 'maybe', 'May help with heavy previews or effects; uses more battery'
    return 'none', 'No speed-up expected; the RTX only adds power use and heat'


def apps(**_):
    """Visible apps with their GPU preference. Also refreshes stale managed overrides."""
    seen, out = set(), []
    cfg = _config()
    for d in SYSTEM_APP_DIRS:
        try:
            names = sorted(os.listdir(d))
        except OSError:
            continue
        for fn in names:
            if not fn.endswith('.desktop') or fn in seen:
                continue
            seen.add(fn)
            src = Path(d) / fn
            keys = _parse(src)
            if not keys or keys.get('Type') != 'Application' or _bool(keys.get('NoDisplay')) or _bool(keys.get('Hidden')):
                continue
            user = USER_APPS / fn
            ukeys = _parse(user) if user.is_file() else None
            managed = bool(ukeys and ukeys.get(MARK) == 'managed')
            if managed and ukeys.get('X-Fusion-Source-Mtime') != str(int(src.stat().st_mtime)):
                _write_override(fn, src, _bool(ukeys.get('PrefersNonDefaultGPU')))     # app was updated: refresh copy
            default = _bool(keys.get('PrefersNonDefaultGPU'))
            effective = _bool(ukeys.get('PrefersNonDefaultGPU')) if ukeys else default
            exe = os.path.basename((keys.get('Exec') or '').split(' ')[0])
            snap = re.match(r'(.+?)_', fn) if d == '/var/lib/snapd/desktop/applications' else None
            exe_key = snap.group(1) if snap else exe
            hint, hint_text = _hint(keys)
            out.append({'id': fn, 'name': keys.get('Name', fn), 'icon': keys.get('Icon', ''), 'source': str(src),
                        'default': 'discrete' if default else 'integrated',
                        'effective': 'discrete' if effective else 'integrated',
                        'choice': cfg.get('apps', {}).get(fn, 'default'),
                        'managed': managed, 'user_file': bool(ukeys) and not managed,
                        'hint': hint, 'hint_text': hint_text, 'compute': COMPUTE_APPS.get(exe_key) or COMPUTE_APPS.get(exe)})
    out.sort(key=lambda a: (a['effective'] != 'discrete', a['hint'] != 'benefits', a['name'].lower()))
    return {'apps': out, 'profile': cfg.get('profile', 'balanced'), 'power_profile': _power_profile()}


def _write_override(app_id, src, discrete):
    text = Path(src).read_text(errors='ignore')
    text = _set_key(text, 'PrefersNonDefaultGPU', 'true' if discrete else 'false')
    text = _set_key(text, 'X-KDE-RunOnDiscreteGpu', 'true' if discrete else 'false')
    text = _set_key(text, MARK, 'managed')
    text = _set_key(text, 'X-Fusion-Source-Mtime', str(int(Path(src).stat().st_mtime)))
    USER_APPS.mkdir(parents=True, exist_ok=True)
    dst = USER_APPS / app_id
    tmp = dst.with_name('.' + app_id + '.tmp')
    tmp.write_text(text)
    tmp.replace(dst)


def _apply_one(app_id, mode, profile):
    """Make the files match the choice under the active profile."""
    if not re.fullmatch(r'[\w.+-]+\.desktop', app_id):
        raise ValueError('bad app id')
    src = _system_entry(app_id)
    if not src:
        raise ValueError(f'{app_id} is not installed')
    user = USER_APPS / app_id
    ukeys = _parse(user) if user.is_file() else None
    if ukeys and ukeys.get(MARK) != 'managed':
        raise PermissionError(f'~/.local/share/applications/{app_id} is your own file; FUSION_OS will not change it')
    default = _bool(_parse(src).get('PrefersNonDefaultGPU'))
    want = None if mode == 'default' or profile == 'battery' else mode == 'discrete'
    if want is None or want == default:
        if ukeys:                         # ours: remove → the app's own default applies again
            user.unlink()
    else:
        _write_override(app_id, src, want)


def set_app_gpu(app_id, mode, **_):
    if mode not in ('discrete', 'integrated', 'default'):
        raise ValueError('mode must be discrete, integrated or default')
    cfg = _config()
    _apply_one(app_id, mode, cfg.get('profile', 'balanced'))
    cfg.setdefault('apps', {})
    if mode == 'default':
        cfg['apps'].pop(app_id, None)
    else:
        cfg['apps'][app_id] = mode
    _save_config(cfg)
    return {'id': app_id, 'choice': mode, 'profile': cfg.get('profile', 'balanced'),
            'note': 'Takes effect the next time the app is opened.'}


def set_profile(name, **_):
    if name not in PROFILES:
        raise ValueError('unknown profile')
    cfg = _config()
    cfg['profile'] = name
    errors = []
    for app_id, mode in list(cfg.get('apps', {}).items()):
        try:
            _apply_one(app_id, mode, name)
        except (ValueError, PermissionError) as e:
            errors.append(str(e))
    _save_config(cfg)
    rc, _, err = _run(['powerprofilesctl', 'set', PROFILES[name]['power']])
    if rc:
        errors.append(f"power mode not changed: {err.strip() or 'powerprofilesctl failed'}")
    return {'profile': name, 'power_profile': _power_profile(), 'errors': errors,
            'note': 'Apps pick up the change the next time they are opened.'}


API = {
    'gpu.status': status,
    'gpu.apps': apps,
    'gpu.set_app': set_app_gpu,
    'gpu.set_profile': set_profile,
}
