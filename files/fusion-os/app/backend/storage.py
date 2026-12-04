"""FUSION_OS Storage Manager — Linux system integration (standard library only).

Everything here reads the real system.  Changes are limited to:
  * personal files / leftover folders  -> moved to the Trash (recoverable, `gio trash`)
  * application caches                 -> contents deleted, only inside known cache roots
  * user temp files                    -> own files in /tmp, /var/tmp older than 7 days
  * packages / snaps / journal          -> native tools (apt-get, snap, flatpak, journalctl)
                                          through pkexec (GNOME's own password dialog)
Every change is requested explicitly by the UI after a confirmation step.
"""
import fnmatch
import hashlib
import heapq
import json
import os
import re
import shutil
import stat
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

HOME = Path.home()
MB = 1024 * 1024
LARGE_FILE = 100 * MB
DUP_MIN = 1 * MB
UNUSED_DAYS = 60


class Cancelled(Exception):
    pass


def _run(argv, timeout=60):
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout, r.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, '', str(e)


def disk_usage(path):
    s = os.statvfs(path)
    total = s.f_blocks * s.f_frsize
    free_all = s.f_bfree * s.f_frsize
    avail = s.f_bavail * s.f_frsize
    used = total - free_all
    return {'total': total, 'used': used, 'available': avail,
            'percent': round(100 * used / (used + avail), 1) if used + avail else 0}


def _blocks(st):
    return st.st_blocks * 512


# ------------------------------------------------------------------ places --
def xdg_dirs():
    dirs = {}
    cfg = HOME / '.config' / 'user-dirs.dirs'
    try:
        for line in cfg.read_text().splitlines():
            m = re.match(r'XDG_(\w+)_DIR="(.*)"', line.strip())
            if m:
                p = Path(m.group(2).replace('$HOME', str(HOME)))
                if p != HOME:
                    dirs[m.group(1).lower()] = p
    except OSError:
        pass
    for k, d in (('documents', 'Documents'), ('download', 'Downloads'), ('pictures', 'Pictures'),
                 ('videos', 'Videos'), ('music', 'Music'), ('desktop', 'Desktop')):
        dirs.setdefault(k, HOME / d)
    return dirs


def cache_roots():
    """Folders whose contents are pure caches that apps rebuild on demand."""
    roots = [HOME / '.cache']
    snap = HOME / 'snap'
    if snap.is_dir():
        for name in os.listdir(snap):
            base = snap / name
            for sub in ('common/.cache',):
                if (base / sub).is_dir():
                    roots.append(base / sub)
            try:
                for rev in os.listdir(base):
                    if rev.isdigit() and (base / rev / '.cache').is_dir():
                        roots.append(base / rev / '.cache')
            except OSError:
                pass
    for extra in ('.npm/_cacache', '.cargo/registry/cache', '.gradle/caches', '.var/app'):
        p = HOME / extra
        if p.is_dir() and extra != '.var/app':
            roots.append(p)
    var_app = HOME / '.var' / 'app'
    if var_app.is_dir():
        for app in os.listdir(var_app):
            c = var_app / app / 'cache'
            if c.is_dir():
                roots.append(c)
    return roots


def steam_libraries():
    libs = []
    for base in (HOME / 'snap/steam/common/.local/share/Steam', HOME / '.local/share/Steam',
                 HOME / '.var/app/com.valvesoftware.Steam/.local/share/Steam'):
        vdf = base / 'steamapps' / 'libraryfolders.vdf'
        if vdf.is_file():
            for m in re.finditer(r'"path"\s+"([^"]+)"', vdf.read_text(errors='ignore')):
                p = Path(m.group(1)) / 'steamapps'
                if p.is_dir() and p not in libs:
                    libs.append(p)
            if (base / 'steamapps').is_dir() and base / 'steamapps' not in libs:
                libs.append(base / 'steamapps')
    return libs


# ------------------------------------------------------------------ scan ----
CATEGORIES = [
    # id, label, description
    ('apps', 'Applications', 'Installed packages, snaps, Flatpaks, games and their data'),
    ('documents', 'Documents', 'Your Documents folder'),
    ('downloads', 'Downloads', 'Your Downloads folder'),
    ('media', 'Videos & Images', 'Pictures and Videos folders'),
    ('personal', 'Other Personal Files', 'Everything else you keep in your home folder'),
    ('caches', 'Application Caches', 'Data apps rebuild automatically'),
    ('temp', 'Temporary Files', 'Trash, temp folders, crash reports'),
    ('system', 'System', 'Ubuntu itself, logs, swap and everything outside your home folder'),
]


class Scanner:
    """One pass over the home folder, attributing every byte to one category."""

    def __init__(self, emit=None, cancel=None):
        self.emit = emit or (lambda *_: None)
        self.cancel = cancel or (lambda: False)
        self.x = xdg_dirs()
        self.cache_roots = [str(p) for p in cache_roots()]
        self.steam = [str(p) for p in steam_libraries()]
        self.trash = str(HOME / '.local/share/Trash')
        self.sizes = {c[0]: 0 for c in CATEGORIES}
        self.sub = {}                       # category -> {label: bytes}
        self.dir_sizes = {}                 # path -> bytes for depth <= 3 under HOME
        self.large_files = []               # heap of (size, path)
        self.dup_candidates = []            # (size, path, mtime)
        self.cache_items = {}               # cache folder -> bytes
        self.files = 0
        self.denied = 0
        self.seen_inodes = set()

    def _category(self, path):
        """Category for a path under HOME (prefix rules, most specific first)."""
        for r in self.cache_roots:
            if path == r or path.startswith(r + '/'):
                m = re.match(re.escape(str(HOME)) + r'/snap/([^/]+)/', r + '/')
                return 'caches', (f'{m.group(1)} (snap)' if m else r.replace(str(HOME), '~', 1))
        if path == self.trash or path.startswith(self.trash + '/'):
            return 'temp', 'Trash'
        for s in self.steam:
            if path == s or path.startswith(s + '/'):
                return 'apps', 'Steam games'
        for key, cat in (('documents', 'documents'), ('download', 'downloads'),
                         ('pictures', 'media'), ('videos', 'media')):
            d = str(self.x.get(key, ''))
            if d and (path == d or path.startswith(d + '/')):
                return cat, None
        rel = path[len(str(HOME)) + 1:]
        top = rel.split('/', 1)[0]
        if top in ('snap', '.var', '.local', '.config', '.mozilla', '.steam', '.vscode') or \
                (top.startswith('.') and top not in ('.ssh', '.gnupg')):
            if top == '.local' and rel.startswith('.local/share/flatpak'):
                return 'apps', 'Flatpak apps (user)'
            return 'apps', 'App data & settings'
        return 'personal', None

    def scan_home(self):
        home = str(HOME)
        home_dev = os.lstat(home).st_dev
        stack = [home]
        t_last = 0
        while stack:
            if self.cancel():
                raise Cancelled()
            d = stack.pop()
            try:
                it = os.scandir(d)
            except OSError:
                self.denied += 1
                continue
            cat_d, sub_d = self._category(d) if d != home else ('personal', None)
            with it:
                for e in it:
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        self.denied += 1
                        continue
                    if stat.S_ISDIR(st.st_mode):
                        if st.st_dev != home_dev:
                            continue                    # other mounts (gvfs, fuse, ...)
                        stack.append(e.path)
                        size = _blocks(st)
                        cat, sub = self._category(e.path)
                    else:
                        if st.st_nlink > 1:
                            key = (st.st_dev, st.st_ino)
                            if key in self.seen_inodes:
                                continue
                            self.seen_inodes.add(key)
                        size = _blocks(st)
                        cat, sub = (cat_d, sub_d) if d != home else self._category(e.path)
                        self.files += 1
                        if stat.S_ISREG(st.st_mode):
                            if size >= LARGE_FILE:
                                heapq.heappush(self.large_files, (size, e.path, st.st_mtime, cat))
                                if len(self.large_files) > 60:
                                    heapq.heappop(self.large_files)
                            if cat in ('documents', 'downloads', 'media', 'personal') and st.st_size >= DUP_MIN:
                                self.dup_candidates.append((st.st_size, e.path, st.st_mtime))
                    self.sizes[cat] += size
                    if sub:
                        self.sub.setdefault(cat, {})
                        self.sub[cat][sub] = self.sub[cat].get(sub, 0) + size
                    # folder totals (depth <= 3) for "large folders"
                    rel = e.path[len(home) + 1:].split('/')
                    for depth in range(1, min(len(rel), 3) + 1):
                        p = home + '/' + '/'.join(rel[:depth])
                        if p != e.path or stat.S_ISDIR(st.st_mode):
                            self.dir_sizes[p] = self.dir_sizes.get(p, 0) + size
                    if cat == 'caches':
                        for r in self.cache_roots:
                            if e.path.startswith(r + '/'):
                                first = r + '/' + e.path[len(r) + 1:].split('/', 1)[0]
                                self.cache_items[first] = self.cache_items.get(first, 0) + size
                                break
            now = time.monotonic()
            if now - t_last > 0.25:
                t_last = now
                self.emit('storage-scan', {'files': self.files, 'path': d.replace(home, '~', 1),
                                           'bytes': sum(self.sizes.values())})


def _dpkg_sizes():
    rc, out, _ = _run(['dpkg-query', '-W', '-f', '${Package}\t${Installed-Size}\t${Status}\t${Priority}\t${Essential}\n'])
    pkgs = {}
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) < 5:
            continue
        name, size, status, prio, ess = parts
        pkgs[name] = {'size': int(size or 0) * 1024, 'installed': status.endswith('installed') and 'not-installed' not in status,
                      'config_only': 'config-files' in status, 'priority': prio, 'essential': ess == 'yes'}
    return pkgs


def _snaps():
    """[{name, rev, disabled, size}] from `snap list --all` + the .snap files."""
    rc, out, _ = _run(['snap', 'list', '--all'])
    snaps = []
    for line in out.splitlines()[1:]:
        cols = line.split()
        if len(cols) < 4:
            continue
        name, ver, rev = cols[0], cols[1], cols[2]
        notes = cols[-1] if len(cols) >= 6 else ''
        f = Path(f'/var/lib/snapd/snaps/{name}_{rev}.snap')
        try:
            size = f.stat().st_size
        except OSError:
            size = 0
        snaps.append({'name': name, 'version': ver, 'rev': rev, 'disabled': 'disabled' in notes,
                      'size': size, 'base': notes in ('base', 'core', 'snapd') or name.startswith('core') or name in ('snapd', 'bare')})
    return snaps


def _dir_size(path, cancel=None):
    total = 0
    stack = [str(path)]
    seen = set()
    while stack:
        if cancel and cancel():
            raise Cancelled()
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISDIR(st.st_mode):
                        stack.append(e.path)
                    elif st.st_nlink > 1:
                        if (st.st_dev, st.st_ino) in seen:
                            continue
                        seen.add((st.st_dev, st.st_ino))
                    total += _blocks(st)
        except OSError:
            pass
    return total


def _user_temp(min_age_days=7):
    """Own, regular temp files older than min_age_days (safe to delete)."""
    uid = os.getuid()
    cutoff = time.time() - min_age_days * 86400
    found, total = [], 0
    for root in ('/tmp', '/var/tmp'):
        for dirpath, dirnames, filenames in os.walk(root, onerror=lambda e: None):
            # never descend into other users' or system-managed private dirs
            dirnames[:] = [d for d in dirnames if not d.startswith(('systemd-private-', 'snap-private-tmp', '.X11-unix', '.ICE-unix', '.XIM-unix', '.font-unix', 'claude-'))]
            for fn in filenames:
                p = os.path.join(dirpath, fn)
                try:
                    st = os.lstat(p)
                except OSError:
                    continue
                if st.st_uid == uid and stat.S_ISREG(st.st_mode) and st.st_mtime < cutoff:
                    found.append(p)
                    total += _blocks(st)
    return found, total


def _crash_reports():
    files, total = [], 0
    for p in Path('/var/crash').glob('*.crash'):
        try:
            st = p.stat()
        except OSError:
            continue
        files.append({'path': str(p), 'size': _blocks(st), 'mine': st.st_uid == os.getuid()})
        total += _blocks(st)
    return files, total


def _apt_archives():
    total, n = 0, 0
    for p in Path('/var/cache/apt/archives').glob('*.deb'):
        try:
            total += _blocks(p.stat())
            n += 1
        except OSError:
            pass
    return total, n


def _journal_size():
    rc, out, err = _run(['journalctl', '--disk-usage'])
    m = re.search(r'take up ([\d.]+)([KMGT]?)', out + err)
    if not m:
        return 0
    mult = {'': 1, 'K': 1024, 'M': MB, 'G': MB * 1024, 'T': MB * MB}[m.group(2)]
    return int(float(m.group(1)) * mult)


def _mounted_disks():
    disks = []
    seen = set()
    for line in open('/proc/mounts'):
        dev, mnt, fs = line.split()[:3]
        if not dev.startswith('/dev/') or dev.startswith('/dev/loop') or fs in ('squashfs', 'vfat') and mnt.startswith('/boot'):
            continue
        if fs not in ('ext4', 'ext3', 'btrfs', 'xfs', 'ntfs', 'ntfs3', 'fuseblk', 'exfat', 'vfat', 'f2fs'):
            continue
        mnt = mnt.replace('\\040', ' ')
        if dev in seen:
            continue
        seen.add(dev)
        try:
            u = disk_usage(mnt)
        except OSError:
            continue
        disks.append({'device': dev, 'mount': mnt, 'fs': fs, **u})
    return disks


def overview(emit=None, cancel=None):
    """Full storage picture: totals, category breakdown, cleanup findings."""
    emit = emit or (lambda *_: None)
    t0 = time.monotonic()
    usage = disk_usage(str(HOME))
    same_fs = os.stat('/').st_dev == os.stat(str(HOME)).st_dev

    sc = Scanner(emit, cancel)
    sc.scan_home()

    emit('storage-scan', {'files': sc.files, 'path': 'installed packages', 'bytes': sum(sc.sizes.values())})
    pkgs = _dpkg_sizes()
    deb_total = sum(p['size'] for p in pkgs.values() if p['installed'])
    snaps = _snaps()
    snap_total = sum(s['size'] for s in snaps)
    flatpak_sys = _dir_size('/var/lib/flatpak', cancel) if os.path.isdir('/var/lib/flatpak') else 0
    apt_arch, apt_n = _apt_archives()
    journal = _journal_size()
    temp_files, temp_total = _user_temp()
    crashes, crash_total = _crash_reports()
    swap = 0
    for sw in ('/swap.img', '/swapfile'):
        try:
            swap += os.stat(sw).st_size
        except OSError:
            pass

    sizes = dict(sc.sizes)
    sub = {k: dict(v) for k, v in sc.sub.items()}
    if same_fs:
        sizes['apps'] += deb_total + snap_total + flatpak_sys
        sub.setdefault('apps', {})
        sub['apps']['Ubuntu packages (.deb)'] = deb_total
        sub['apps']['Snaps (incl. old revisions)'] = snap_total
        if flatpak_sys:
            sub['apps']['Flatpak apps (system)'] = flatpak_sys
        sizes['caches'] += apt_arch
        sub.setdefault('caches', {})['Downloaded package archives'] = apt_arch
        sizes['temp'] += temp_total + crash_total
        sub.setdefault('temp', {})
        if temp_total:
            sub['temp']['Old temp files (yours)'] = temp_total
        if crash_total:
            sub['temp']['Crash reports'] = crash_total
        measured = sum(sizes.values()) - sizes['system']
        sizes['system'] = max(0, usage['used'] - measured)
        sub['system'] = {'System logs (journal)': journal, 'Swap file': swap,
                         'Kernel, libraries & system data': max(0, sizes['system'] - journal - swap)}
    # else: home is its own filesystem; system files live on another disk (shown in disks)

    cats = [{'id': cid, 'label': label, 'desc': desc, 'bytes': sizes.get(cid, 0),
             'parts': sorted(({'label': k, 'bytes': v} for k, v in sub.get(cid, {}).items() if v > 0),
                             key=lambda p: -p['bytes'])}
            for cid, label, desc in CATEGORIES]

    large_files = [{'path': p, 'bytes': s, 'mtime': m, 'category': c}
                   for s, p, m, c in sorted(sc.large_files, reverse=True)]
    home_s = str(HOME)
    folders = sorted(((p, s) for p, s in sc.dir_sizes.items() if s >= 200 * MB), key=lambda x: -x[1])
    # keep the most specific large folders (drop a parent when one child holds ≥ 85% of it)
    large_folders = []
    for p, s in folders:
        large_folders.append({'path': p, 'bytes': s, 'depth': p[len(home_s) + 1:].count('/') + 1})
    large_folders = large_folders[:40]

    caches = [{'path': p, 'bytes': s, 'name': _cache_name(p), 'supported': _cache_supported(p),
               'running': _app_running_for_cache(p)}
              for p, s in sorted(sc.cache_items.items(), key=lambda x: -x[1]) if s > 0]

    disabled = [s for s in snaps if s['disabled']]
    trash = sc.sub.get('temp', {}).get('Trash', 0)
    findings = {
        'trash': trash,
        'apt_archives': {'bytes': apt_arch, 'count': apt_n},
        'snap_revisions': {'bytes': sum(s['size'] for s in disabled),
                           'items': [{'name': s['name'], 'rev': s['rev'], 'bytes': s['size']} for s in disabled]},
        'journal': journal,
        'temp_files': {'bytes': temp_total, 'count': len(temp_files)},
        'crash_reports': {'bytes': crash_total, 'items': crashes},
        'thumbnails': sc.cache_items.get(str(HOME / '.cache/thumbnails'), 0),
        'config_only_packages': [n for n, p in pkgs.items() if p['config_only'] and not purge_blocked(n)],
    }
    return {
        'disk': usage,
        'same_fs': same_fs,
        'disks': _mounted_disks(),
        'categories': cats,
        'large_files': large_files,
        'large_folders': large_folders,
        'caches': caches,
        'findings': findings,
        'recommendations': recommendations(findings, caches, large_files),
        'dup_candidates': len(sc.dup_candidates),
        'stats': {'files': sc.files, 'unreadable': sc.denied, 'seconds': round(time.monotonic() - t0, 1)},
    }


# ------------------------------------------------------------------ caches --
SUPPORTED_CACHES = {
    # folder name under a cache root -> human name (known to be rebuilt safely)
    'thumbnails': 'Thumbnails', 'mesa_shader_cache': 'GPU shader cache (Mesa)',
    'mesa_shader_cache_db': 'GPU shader cache (Mesa)', 'nvidia': 'GPU shader cache (NVIDIA)',
    'fontconfig': 'Font cache', 'pip': 'Python pip downloads', 'yarn': 'Yarn cache',
    'go-build': 'Go build cache', 'mozilla': 'Firefox cache', 'google-chrome': 'Chrome cache',
    'chromium': 'Chromium cache', 'BraveSoftware': 'Brave cache', 'thunderbird': 'Thunderbird cache',
    'gstreamer-1.0': 'GStreamer registry', 'tracker3': 'Search index cache', 'babl': 'babl cache',
    'gegl-0.4': 'GEGL cache', 'gnome-software': 'Software app cache', 'snap-store': 'App Center cache',
    'vscode-cpptools': 'VS Code C++ cache', 'typescript': 'TypeScript cache', 'npm': 'npm cache',
    'pnpm': 'pnpm cache', 'electron': 'Electron downloads', 'ms-playwright': 'Playwright browsers',
    'nothing-widgets': 'Nothing widgets art cache', 'ubuntu-report': 'Ubuntu report cache',
    'update-manager-core': 'Update manager cache', 'evolution': 'Evolution cache', 'Code': 'VS Code cache',
    '_cacache': 'npm cache',
}


def _cache_name(path):
    p = Path(path)
    snap = re.match(rf'{re.escape(str(HOME))}/snap/([^/]+)/', path + '/')
    base = SUPPORTED_CACHES.get(p.name, p.name)
    return f'{base} ({snap.group(1)} snap)' if snap else base


def _cache_supported(path):
    return Path(path).name in SUPPORTED_CACHES


def _running_processes():
    names = set()
    for pid in os.listdir('/proc'):
        if pid.isdigit():
            try:
                names.add(Path(f'/proc/{pid}/comm').read_text().strip().lower())
            except OSError:
                pass
    return names


_CACHE_PROC = {'mozilla': 'firefox', 'google-chrome': 'chrome', 'chromium': 'chromium', 'BraveSoftware': 'brave',
               'thunderbird': 'thunderbird', 'Code': 'code', 'evolution': 'evolution'}


def _app_running_for_cache(path):
    m = re.match(rf'{re.escape(str(HOME))}/snap/([^/]+)/', path + '/')
    proc = m.group(1) if m else _CACHE_PROC.get(Path(path).name)
    if not proc:
        return False
    procs = _running_processes()
    return any(proc.lower() in p for p in procs)


def recommendations(f, caches, large_files):
    rec = []

    def add(rid, title, detail, nbytes, level, action):
        if nbytes > 0:
            rec.append({'id': rid, 'title': title, 'detail': detail, 'bytes': nbytes, 'level': level, 'action': action})

    add('trash', 'Empty the Trash', 'Files you already deleted.', f['trash'], 'safe', {'type': 'empty-trash'})
    add('apt', 'Remove downloaded package archives', f"{f['apt_archives']['count']} installer files apt keeps after updates (sudo apt-get clean).",
        f['apt_archives']['bytes'], 'safe', {'type': 'apt-clean'})
    sup = [c for c in caches if c['supported'] and not c['running']]
    add('caches', 'Clear app caches', f'{len(sup)} caches that apps rebuild automatically (closed apps only).',
        sum(c['bytes'] for c in sup), 'safe', {'type': 'clear-cache', 'paths': [c['path'] for c in sup]})
    add('temp', 'Delete old temporary files', f"{f['temp_files']['count']} of your files in /tmp and /var/tmp older than 7 days.",
        f['temp_files']['bytes'], 'safe', {'type': 'user-temp'})
    sr = f['snap_revisions']
    add('snaps', 'Remove old snap versions', f"{len(sr['items'])} disabled revisions kept for rollback.",
        sr['bytes'], 'advanced', {'type': 'snap-revisions', 'items': sr['items']})
    add('journal', 'Shrink system logs', 'Keep the newest 200 MB of the systemd journal.',
        max(0, f['journal'] - 200 * MB), 'advanced', {'type': 'journal-vacuum'})
    cr = f['crash_reports']
    add('crash', 'Delete crash reports', f"{len(cr['items'])} reports in /var/crash.", cr['bytes'], 'advanced',
        {'type': 'crash-reports'})
    old_dl = [x for x in large_files if x['category'] == 'downloads' and time.time() - x['mtime'] > 90 * 86400]
    add('downloads', 'Review old large downloads', f'{len(old_dl)} files over 100 MB untouched for 90+ days.',
        sum(x['bytes'] for x in old_dl), 'review', {'type': 'review', 'tab': 'large'})
    return sorted(rec, key=lambda r: ({'safe': 0, 'advanced': 1, 'review': 2}[r['level']], -r['bytes']))


# ------------------------------------------------------------------ duplicates
def find_duplicates(emit=None, cancel=None, min_size=DUP_MIN):
    emit = emit or (lambda *_: None)
    cancel = cancel or (lambda: False)
    sc = Scanner(None, cancel)
    sc.scan_home()
    by_size = {}
    for size, path, mtime in sc.dup_candidates:
        if size >= min_size:
            by_size.setdefault(size, []).append((path, mtime))
    groups = [v for v in by_size.values() if len(v) > 1]
    todo = sum(len(g) for g in groups)
    done = 0

    def h(path, full):
        d = hashlib.blake2b(digest_size=20)
        with open(path, 'rb') as fh:
            if not full:
                d.update(fh.read(64 * 1024))
                try:
                    fh.seek(-64 * 1024, os.SEEK_END)
                except OSError:
                    pass
                d.update(fh.read(64 * 1024))
            else:
                while chunk := fh.read(1024 * 1024):
                    if cancel():
                        raise Cancelled()
                    d.update(chunk)
        return d.hexdigest()

    result = []
    t_last = 0
    for group in groups:
        size = os.path.getsize(group[0][0]) if os.path.exists(group[0][0]) else 0
        partial = {}
        for path, mtime in group:
            if cancel():
                raise Cancelled()
            done += 1
            try:
                partial.setdefault(h(path, False), []).append((path, mtime))
            except OSError:
                continue
            if time.monotonic() - t_last > 0.2:
                t_last = time.monotonic()
                emit('storage-dups', {'done': done, 'total': todo, 'path': path.replace(str(HOME), '~', 1)})
        for cands in partial.values():
            if len(cands) < 2:
                continue
            full = {}
            for path, mtime in cands:
                try:
                    full.setdefault(h(path, True), []).append({'path': path, 'mtime': mtime})
                except OSError:
                    continue
            for digest, files in full.items():
                if len(files) > 1:
                    files.sort(key=lambda f: f['mtime'])
                    result.append({'hash': digest, 'size': size, 'files': files, 'wasted': size * (len(files) - 1)})
    result.sort(key=lambda g: -g['wasted'])
    return {'groups': result, 'wasted': sum(g['wasted'] for g in result), 'checked': todo}


# ------------------------------------------------------------------ apps -----
PROTECTED = {
    'gnome-shell', 'nautilus', 'gnome-control-center', 'gnome-terminal', 'ptyxis', 'gnome-session',
    'gdm3', 'ubuntu-desktop', 'ubuntu-desktop-minimal', 'snapd', 'apt', 'dpkg', 'sudo', 'network-manager',
    'gnome-settings-daemon', 'yelp', 'ubuntu-session', 'xdg-desktop-portal', 'xdg-desktop-portal-gnome',
}


def _desktop_entries():
    dirs = [('/usr/share/applications', 'deb'), ('/usr/local/share/applications', 'local'),
            ('/var/lib/snapd/desktop/applications', 'snap'), (str(HOME / '.local/share/applications'), 'user'),
            ('/var/lib/flatpak/exports/share/applications', 'flatpak'),
            (str(HOME / '.local/share/flatpak/exports/share/applications'), 'flatpak')]
    out = []
    for d, kind in dirs:
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for fn in names:
            if not fn.endswith('.desktop'):
                continue
            path = os.path.join(d, fn)
            info = {'id': fn, 'path': path, 'kind': kind}
            try:
                section = False
                for line in open(path, errors='ignore'):
                    line = line.strip()
                    if line.startswith('['):
                        section = line == '[Desktop Entry]'
                        continue
                    if not section or '=' not in line:
                        continue
                    k, v = line.split('=', 1)
                    if k in ('Name', 'Exec', 'Icon', 'NoDisplay', 'Type', 'Hidden', 'OnlyShowIn', 'NotShowIn'):
                        info.setdefault(k, v)
            except OSError:
                continue
            if info.get('Type') != 'Application' or info.get('NoDisplay') == 'true' or info.get('Hidden') == 'true':
                continue
            out.append(info)
    return out


def _gnome_usage():
    usage = {}
    try:
        root = ET.parse(HOME / '.local/share/gnome-shell/application_state').getroot()
        for el in root.iter('application'):
            usage[el.get('id')] = {'score': int(el.get('score', 0)), 'last_seen': int(el.get('last-seen', 0))}
    except (OSError, ET.ParseError):
        pass
    return usage


def applications(emit=None, cancel=None):
    """Installed apps with size, last use and how to uninstall them."""
    entries = _desktop_entries()
    usage = _gnome_usage()
    pkgs = _dpkg_sizes()
    snaps = {s['name']: s for s in _snaps() if not s['disabled']}
    snap_sizes = {}
    for s in _snaps():
        snap_sizes[s['name']] = snap_sizes.get(s['name'], 0) + s['size']

    deb_paths = [e['path'] for e in entries if e['kind'] == 'deb']
    owner = {}
    for i in range(0, len(deb_paths), 200):
        rc, out, _ = _run(['dpkg', '-S'] + deb_paths[i:i + 200])
        for line in out.splitlines():
            if ': ' in line:
                pk, p = line.split(': ', 1)
                owner[p.strip()] = pk.split(',')[0].split(':')[0].strip()

    apps = {}
    now = time.time()
    for e in entries:
        kind = e['kind']
        uninstall = None
        size = 0
        data_size = 0
        pkg = None
        protected = False
        if kind == 'snap':
            pkg = e['id'].split('_', 1)[0]
            s = snaps.get(pkg)
            if not s:
                continue
            size = snap_sizes.get(pkg, 0)
            data = HOME / 'snap' / pkg
            data_size = _dir_size(data, cancel) if data.is_dir() else 0
            uninstall = {'type': 'uninstall-snap', 'name': pkg}
            protected = s['base'] or pkg in ('snapd', 'firmware-updater', 'snapd-desktop-integration', 'prompting-client')
        elif kind == 'deb':
            pkg = owner.get(e['path'])
            if not pkg or pkg not in pkgs:
                continue
            p = pkgs[pkg]
            size = p['size']
            uninstall = {'type': 'uninstall-deb', 'name': pkg}
            protected = p['essential'] or p['priority'] in ('required', 'important') or pkg in PROTECTED
        elif kind == 'flatpak':
            pkg = e['id'][:-8]
            uninstall = {'type': 'uninstall-flatpak', 'name': pkg,
                         'user': e['path'].startswith(str(HOME))}
            data = HOME / '.var/app' / pkg
            data_size = _dir_size(data, cancel) if data.is_dir() else 0
        elif kind == 'user' and 'steam://rungameid/' in e.get('Exec', ''):
            gid = re.search(r'rungameid/(\d+)', e['Exec']).group(1)
            pkg = f'steam:{gid}'
            size = _steam_game_size(gid)
            uninstall = {'type': 'steam-uninstall', 'appid': gid}
        else:
            continue
        key = pkg
        u = usage.get(e['id'], {})
        last = u.get('last_seen', 0)
        prev = apps.get(key)
        if prev:
            prev['last_used'] = max(prev['last_used'], last)
            prev['score'] += u.get('score', 0)
            continue
        apps[key] = {
            'name': e.get('Name', e['id']), 'desktop_id': e['id'], 'icon': e.get('Icon', ''),
            'kind': kind if kind != 'user' else 'steam', 'package': pkg, 'bytes': size, 'data_bytes': data_size,
            'last_used': last, 'score': u.get('score', 0), 'protected': protected, 'uninstall': uninstall,
        }
    out = list(apps.values())
    for a in out:
        a['unused'] = not a['protected'] and (a['last_used'] == 0 or now - a['last_used'] > UNUSED_DAYS * 86400)
        a['days_since_use'] = None if not a['last_used'] else int((now - a['last_used']) // 86400)
    out.sort(key=lambda a: -(a['bytes'] + a['data_bytes']))
    return {'apps': out, 'tracking_note': 'Last use comes from GNOME Shell (it records apps opened from the dock, grid or search).'}


def _steam_game_size(appid):
    for lib in steam_libraries():
        mf = lib / f'appmanifest_{appid}.acf'
        if mf.is_file():
            m = re.search(r'"SizeOnDisk"\s+"(\d+)"', mf.read_text(errors='ignore'))
            if m:
                return int(m.group(1))
    return 0


def simulate_uninstall(pkg):
    """What apt would remove together with this package (shown before confirming)."""
    if not re.fullmatch(r'[a-z0-9][a-z0-9+.-]+', pkg):
        return {'error': 'bad package name'}
    rc, out, err = _run(['apt-get', '-s', 'remove', pkg])
    removed = re.findall(r'^Remv (\S+)', out, re.M)
    meta = [p for p in removed if p.startswith('ubuntu-desktop') or p in PROTECTED]
    return {'removes': removed, 'blocked': bool(meta), 'blocked_by': meta, 'error': err.strip() if rc else ''}


# ------------------------------------------------------------------ leftovers
_KNOWN_DATA = {
    'autostart', 'dconf', 'gtk-3.0', 'gtk-4.0', 'gnome-session', 'pulse', 'ibus', 'enchant', 'evolution',
    'goa-1.0', 'nautilus', 'gnome-shell', 'keyrings', 'recently-used.xbel', 'Trash', 'applications', 'icons',
    'fonts', 'themes', 'backgrounds', 'sounds', 'mime', 'user-dirs.dirs', 'user-dirs.locale', 'monitors.xml',
    'systemd', 'fontconfig', 'menus', 'mimeapps.list', 'tracker3', 'gvfs-metadata', 'session', 'xdg-desktop-portal',
    'flatpak', 'nothing-widgets', 'ubuntu-theme-backup', 'gnome-control-center', 'gnome-initial-setup-done',
    'yelp', 'baobab', 'environment.d', 'containers', 'wireplumber', 'pipewire', 'ubuntu-report', 'zeitgeist',
    'thumbnails', 'event-sound-cache.tdb.ubuntu.x86_64-pc-linux-gnu', 'gnome-software', 'mesa_shader_cache',
    'mesa_shader_cache_db', 'nvidia', 'fusion-os', 'Code', 'vlc', 'libreoffice', 'gnome-remote-desktop',
}


def leftovers(emit=None, cancel=None):
    """Data left behind by apps that are no longer installed."""
    pkgs = _dpkg_sizes()
    installed = {n.lower() for n, p in pkgs.items() if p['installed']}
    snaps = {s['name'] for s in _snaps()}
    flat = set()
    for d in ('/var/lib/flatpak/app', str(HOME / '.local/share/flatpak/app')):
        try:
            flat |= set(os.listdir(d))
        except OSError:
            pass
    desktop = {e['id'][:-8].lower() for e in _desktop_entries()}
    bins = set()
    for d in os.environ.get('PATH', '/usr/bin:/bin').split(':') + ['/usr/games', '/snap/bin']:
        try:
            bins |= {b.lower() for b in os.listdir(d)}
        except OSError:
            pass
    known = installed | {s.lower() for s in snaps} | {f.lower() for f in flat} | desktop | bins

    def matches(name):
        n = name.lower().lstrip('.')
        if name in _KNOWN_DATA or n in known:
            return True
        for token in re.split(r'[._\- ]', n):
            if len(token) >= 4 and (token in known or any(k.startswith(token) for k in installed if len(k) < 40)):
                return True
        return False

    items = []
    # 1) data of removed snaps: certain
    snapdir = HOME / 'snap'
    if snapdir.is_dir():
        for name in os.listdir(snapdir):
            if name not in snaps:
                p = snapdir / name
                items.append({'path': str(p), 'bytes': _dir_size(p, cancel), 'reason': f'snap "{name}" is not installed',
                              'confidence': 'certain', 'action': {'type': 'trash-path', 'path': str(p)}})
    # 2) Flatpak app data whose app is gone: certain
    var_app = HOME / '.var/app'
    if var_app.is_dir():
        for app in os.listdir(var_app):
            if app not in flat:
                p = var_app / app
                items.append({'path': str(p), 'bytes': _dir_size(p, cancel), 'reason': f'Flatpak {app} is not installed',
                              'confidence': 'certain', 'action': {'type': 'trash-path', 'path': str(p)}})
    # 3) removed .deb packages that left system config behind: certain (purge)
    for name, p in pkgs.items():
        if p['config_only'] and not purge_blocked(name) and p['priority'] not in ('required', 'important'):
            items.append({'path': f'package {name}', 'bytes': 0, 'reason': 'removed package, settings remain (dpkg "rc")',
                          'confidence': 'certain', 'action': {'type': 'purge-rc', 'name': name}})
    # 4) folders in ~/.config, ~/.local/share, ~/.cache that match nothing installed: possible
    for base in (HOME / '.config', HOME / '.local/share', HOME / '.cache'):
        try:
            names = os.listdir(base)
        except OSError:
            continue
        for name in names:
            p = base / name
            if not p.is_dir() or p.is_symlink() or matches(name):
                continue
            size = _dir_size(p, cancel)
            if size < 64 * 1024:
                continue
            items.append({'path': str(p), 'bytes': size, 'reason': 'no installed app matches this name',
                          'confidence': 'possible', 'action': {'type': 'trash-path', 'path': str(p)}})
    items.sort(key=lambda i: ({'certain': 0, 'possible': 1}[i['confidence']], -i['bytes']))
    return {'items': items}


# ------------------------------------------------------------------ cleanup --
class UnsafePath(Exception):
    pass


def _inside(path, root):
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path != root and path.startswith(root + os.sep)


def _check_trashable(path):
    """Personal/leftover items: must be inside HOME, not HOME itself or a standard folder."""
    real = os.path.realpath(path)
    if not _inside(real, HOME):
        raise UnsafePath(f'{path} is outside your home folder')
    protected = {str(HOME / d) for d in ('.config', '.local', '.local/share', '.cache', 'snap', '.ssh', '.gnupg',
                                          '.local/share/keyrings', '.var', '.var/app')}
    protected |= {str(p) for p in xdg_dirs().values()}
    if real in protected:
        raise UnsafePath(f'{path} is a standard folder and is never removed')
    if not os.path.lexists(path):
        raise UnsafePath(f'{path} no longer exists')


def _check_cache(path):
    for root in cache_roots():
        if _inside(path, root) or os.path.realpath(path) == os.path.realpath(root):
            return
    raise UnsafePath(f'{path} is not inside a known cache folder')


def _trash(path):
    _check_trashable(path)
    rc, out, err = _run(['gio', 'trash', '--', path])
    if rc:
        raise RuntimeError(err.strip() or f'could not move {path} to the Trash')


def _clear_cache(path):
    _check_cache(path)
    freed = 0
    real = os.path.realpath(path)
    if os.path.isdir(real) and not os.path.islink(path):
        for e in os.scandir(real):
            size = _dir_size(e.path) if e.is_dir(follow_symlinks=False) else _blocks(e.stat(follow_symlinks=False))
            try:
                if e.is_dir(follow_symlinks=False):
                    shutil.rmtree(e.path)
                else:
                    os.unlink(e.path)
                freed += size
            except OSError:
                pass
    return freed


def _pkexec(argv):
    """Run a fixed system command through polkit (GNOME shows its password dialog)."""
    rc, out, err = _run(['pkexec'] + argv, timeout=1800)
    if rc == 126 or rc == 127:
        raise PermissionError('authentication was cancelled')
    if rc:
        raise RuntimeError((err or out).strip().splitlines()[-1] if (err or out).strip() else f'{argv[0]} failed')
    return out


_NAME = re.compile(r'^[a-z0-9][a-z0-9+.\-]*$')
# Purging these runs maintainer scripts that touch boot / core system files
# (e.g. grub-pc's purge deletes /etc/default/grub, which grub-efi also uses).
PURGE_BLOCK = ('grub', 'shim', 'efibootmgr', 'systemd', 'initramfs', 'linux-base', 'cryptsetup', 'lvm2',
               'mdadm', 'plymouth', 'network-manager', 'netplan', 'udev', 'dbus', 'polkit', 'apparmor', 'snapd')


def purge_blocked(name):
    return name.startswith(PURGE_BLOCK)


def describe(action):
    """Plain-language description + exact command shown in the confirmation dialog."""
    t = action['type']
    if t == 'trash-path':
        return {'text': f"Move {action['path'].replace(str(HOME), '~', 1)} to the Trash (you can restore it)", 'kind': 'trash'}
    if t == 'clear-cache':
        return {'text': f"Delete the contents of {len(action['paths'])} cache folder(s)", 'kind': 'delete',
                'paths': [p.replace(str(HOME), '~', 1) for p in action['paths']]}
    if t == 'empty-trash':
        return {'text': 'Permanently delete everything in the Trash', 'kind': 'delete'}
    if t == 'user-temp':
        return {'text': 'Delete your own files in /tmp and /var/tmp older than 7 days', 'kind': 'delete'}
    if t == 'apt-clean':
        return {'text': 'Remove downloaded .deb installers (they can be downloaded again)', 'kind': 'system', 'command': 'pkexec apt-get clean'}
    if t == 'snap-revisions':
        cmds = [f"snap remove {i['name']} --revision={i['rev']}" for i in action['items']]
        return {'text': 'Remove disabled (old) snap revisions; current versions stay', 'kind': 'system', 'command': 'pkexec ' + ' ; '.join(cmds)}
    if t == 'journal-vacuum':
        return {'text': 'Keep only the newest 200 MB of system logs', 'kind': 'system', 'command': 'pkexec journalctl --vacuum-size=200M'}
    if t == 'crash-reports':
        return {'text': 'Delete crash reports in /var/crash', 'kind': 'system', 'command': 'pkexec find /var/crash -name "*.crash" -delete'}
    if t == 'uninstall-deb':
        return {'text': f"Uninstall {action['name']} with apt", 'kind': 'system', 'command': f"pkexec apt-get remove -y {action['name']}"}
    if t == 'uninstall-snap':
        return {'text': f"Uninstall the {action['name']} snap", 'kind': 'system', 'command': f"snap remove {action['name']}"}
    if t == 'uninstall-flatpak':
        return {'text': f"Uninstall {action['name']} (Flatpak)", 'kind': 'system',
                'command': f"flatpak uninstall {'--user ' if action.get('user') else ''}-y {action['name']}"}
    if t == 'steam-uninstall':
        return {'text': 'Open Steam to uninstall this game', 'kind': 'external', 'command': f"steam://uninstall/{action['appid']}"}
    if t == 'purge-rc':
        return {'text': f"Remove leftover system settings of {action['name']}", 'kind': 'system', 'command': f"pkexec apt-get purge -y {action['name']}"}
    raise ValueError(f'unknown action {t}')


def run_action(action, cancel=None):
    """Perform one confirmed action; returns bytes freed (measured)."""
    t = action['type']
    before = disk_usage(str(HOME))['available']
    freed_hint = 0
    if t == 'trash-path':
        _trash(action['path'])
        # trash keeps the bytes on disk until emptied: report the size moved
        return {'freed': 0, 'moved_to_trash': action.get('bytes', 0)}
    elif t == 'clear-cache':
        for p in action['paths']:
            if cancel and cancel():
                raise Cancelled()
            freed_hint += _clear_cache(p)
    elif t == 'empty-trash':
        # home Trash only (freedesktop layout): files/, info/, expunged/
        trash = HOME / '.local/share/Trash'
        for sub in ('files', 'info', 'expunged'):
            d = trash / sub
            if not d.is_dir() or d.is_symlink():
                continue
            for e in os.scandir(d):
                if cancel and cancel():
                    raise Cancelled()
                try:
                    size = _dir_size(e.path) if e.is_dir(follow_symlinks=False) else _blocks(e.stat(follow_symlinks=False))
                    if e.is_dir(follow_symlinks=False):
                        shutil.rmtree(e.path)
                    else:
                        os.unlink(e.path)
                    freed_hint += size
                except OSError:
                    pass
    elif t == 'user-temp':
        files, _ = _user_temp()
        uid = os.getuid()
        for p in files:
            try:
                st = os.lstat(p)
                if st.st_uid == uid and stat.S_ISREG(st.st_mode):
                    os.unlink(p)
                    freed_hint += _blocks(st)
            except OSError:
                pass
    elif t == 'apt-clean':
        _pkexec(['apt-get', 'clean'])
    elif t == 'snap-revisions':
        parts = []
        for it in action['items']:
            if not (_NAME.match(it['name']) and str(it['rev']).isdigit()):
                raise UnsafePath('bad snap name/revision')
            parts.append(f"/usr/bin/snap remove {it['name']} --revision={it['rev']}")
        _pkexec(['/bin/sh', '-c', ' ; '.join(parts)])
    elif t == 'journal-vacuum':
        _pkexec(['journalctl', '--vacuum-size=200M'])
    elif t == 'crash-reports':
        _pkexec(['find', '/var/crash', '-maxdepth', '1', '-name', '*.crash', '-type', 'f', '-delete'])
    elif t == 'uninstall-deb':
        name = action['name']
        if not _NAME.match(name):
            raise UnsafePath('bad package name')
        sim = simulate_uninstall(name)
        if sim['blocked']:
            raise UnsafePath(f"removing {name} would also remove {', '.join(sim['blocked_by'])}; refused")
        _pkexec(['apt-get', 'remove', '-y', name])
    elif t == 'uninstall-snap':
        if not _NAME.match(action['name']):
            raise UnsafePath('bad snap name')
        rc, out, err = _run(['snap', 'remove', action['name']], timeout=900)   # snapd asks polkit itself
        if rc:
            raise RuntimeError(err.strip() or 'snap remove failed')
    elif t == 'uninstall-flatpak':
        argv = ['flatpak', 'uninstall', '-y'] + (['--user'] if action.get('user') else []) + [action['name']]
        rc, out, err = _run(argv, timeout=900)
        if rc:
            raise RuntimeError(err.strip())
    elif t == 'steam-uninstall':
        if not str(action['appid']).isdigit():
            raise UnsafePath('bad app id')
        subprocess.Popen(['xdg-open', f"steam://uninstall/{action['appid']}"])
        return {'freed': 0, 'external': True}
    elif t == 'purge-rc':
        if not _NAME.match(action['name']):
            raise UnsafePath('bad package name')
        if purge_blocked(action['name']):
            raise UnsafePath(f"{action['name']} is boot/system-critical; its settings are kept")
        _pkexec(['apt-get', 'purge', '-y', action['name']])
    else:
        raise ValueError(f'unknown action {t}')
    after = disk_usage(str(HOME))['available']
    return {'freed': max(after - before, freed_hint, 0)}


def cleanup(actions, emit=None, cancel=None):
    """Run confirmed actions one by one; stops cleanly when cancelled."""
    emit = emit or (lambda *_: None)
    start = disk_usage(str(HOME))['available']
    results = []
    for i, a in enumerate(actions):
        if cancel and cancel():
            results.append({'action': a, 'status': 'cancelled'})
            continue
        emit('storage-clean', {'index': i, 'total': len(actions), 'text': describe(a)['text']})
        try:
            r = run_action(a, cancel)
            results.append({'action': a, 'status': 'done', **r})
        except Cancelled:
            results.append({'action': a, 'status': 'cancelled'})
        except PermissionError as e:
            results.append({'action': a, 'status': 'skipped', 'error': str(e)})
        except Exception as e:  # noqa: BLE001 — reported to the user per item
            results.append({'action': a, 'status': 'failed', 'error': str(e)})
    end = disk_usage(str(HOME))['available']
    return {'results': results, 'recovered': max(0, end - start),
            'moved_to_trash': sum(r.get('moved_to_trash', 0) for r in results)}


def reveal(path):
    """Show a file in Files (no changes)."""
    real = os.path.realpath(path)
    if os.path.exists(real):
        subprocess.Popen(['gio', 'open', os.path.dirname(real) if os.path.isfile(real) else real])
    return True


API = {
    'storage.overview': overview,
    'storage.duplicates': find_duplicates,
    'storage.applications': applications,
    'storage.leftovers': leftovers,
    'storage.simulate_uninstall': lambda name, **_: simulate_uninstall(name),
    'storage.describe': lambda actions, **_: [describe(a) for a in actions],
    'storage.cleanup': cleanup,
    'storage.reveal': lambda path, **_: reveal(path),
}


if __name__ == '__main__':          # quick CLI check: python3 -m backend.storage
    import sys
    what = sys.argv[1] if len(sys.argv) > 1 else 'overview'
    fn = {'overview': overview, 'apps': applications, 'leftovers': leftovers, 'dups': find_duplicates}[what]
    print(json.dumps(fn(), indent=1, default=str)[:6000])
