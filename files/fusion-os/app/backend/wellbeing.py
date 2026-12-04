"""FUSION_OS · Digital Wellbeing backend.

Per-app *active* screen time, recorded by the GNOME Shell extension (fusion-os@local):
the extension measures focus time and stops the clock when you are idle (no input for
2 minutes, unless a video/game inhibits idle) or the screen is locked. It sends finished
segments here; they are stored locally in SQLite and never leave the computer.

Only the app id, its display name and start/end times are stored: no window titles,
no URLs, no content.
"""
import json
import os
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

DATA_DIR = Path(os.environ.get('XDG_DATA_HOME', Path.home() / '.local/share')) / 'fusion-os'
DB_PATH = DATA_DIR / 'wellbeing.db'
DEFAULT_RETENTION_DAYS = 90

SCHEMA = '''
CREATE TABLE IF NOT EXISTS segments (app_id TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL);
CREATE INDEX IF NOT EXISTS seg_start ON segments(start);
CREATE TABLE IF NOT EXISTS apps (app_id TEXT PRIMARY KEY, name TEXT, icon TEXT);
CREATE TABLE IF NOT EXISTS limits (app_id TEXT PRIMARY KEY, minutes INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
'''


def connect(path=None):
    path = Path(path or DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(path), timeout=10)
    db.execute('PRAGMA journal_mode=WAL')
    db.executescript(SCHEMA)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return db


def _setting(db, key, default=None):
    row = db.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
    return json.loads(row[0]) if row else default


def _day_bounds(day):
    start = datetime.combine(day, datetime.min.time()).timestamp()
    end = datetime.combine(day + timedelta(days=1), datetime.min.time()).timestamp()
    return start, end


def _parse_day(d):
    return date.fromisoformat(d) if d else date.today()


# ------------------------------------------------------------------ write --
def add_segments(segments, apps=None, db=None):
    """segments: [{app_id, start, end}] (unix seconds). apps: {app_id: {name, icon}}."""
    db = db or connect()
    now = time.time()
    rows = []
    for s in segments:
        a, b = float(s['start']), float(s['end'])
        if not s.get('app_id') or b - a < 1 or b > now + 60 or a < now - 86400 * 2:
            continue                    # reject empty, future or implausible segments
        rows.append((str(s['app_id'])[:200], a, b))
    with db:
        db.executemany('INSERT INTO segments VALUES (?,?,?)', rows)
        for app_id, meta in (apps or {}).items():
            db.execute('INSERT INTO apps VALUES (?,?,?) ON CONFLICT(app_id) DO UPDATE SET name=excluded.name, icon=excluded.icon',
                       (str(app_id)[:200], str(meta.get('name') or app_id)[:200], str(meta.get('icon') or '')[:200]))
    return len(rows)


def prune(db=None):
    db = db or connect()
    days = int(_setting(db, 'retention_days', DEFAULT_RETENTION_DAYS))
    cutoff = time.time() - days * 86400
    with db:
        n = db.execute('DELETE FROM segments WHERE end < ?', (cutoff,)).rowcount
    return n


# ------------------------------------------------------------------ read ---
def _usage(db, start, end):
    """Seconds per app between start and end (segments clipped to the window)."""
    rows = db.execute('''SELECT app_id, SUM(MIN(end, ?) - MAX(start, ?)) FROM segments
                         WHERE end > ? AND start < ? GROUP BY app_id''', (end, start, start, end)).fetchall()
    return {a: s for a, s in rows if s and s > 0}


def _names(db):
    return {a: {'name': n, 'icon': i} for a, n, i in db.execute('SELECT app_id, name, icon FROM apps')}


def _limits(db):
    return {a: {'minutes': m, 'enabled': bool(e)} for a, m, e in db.execute('SELECT app_id, minutes, enabled FROM limits')}


def today(db=None, day=None):
    """Totals for one day + limits: what the Quick Settings tile needs."""
    db = db or connect()
    d = _parse_day(day)
    start, end = _day_bounds(d)
    usage = _usage(db, start, end)
    names = _names(db)
    apps = sorted(({'app_id': a, 'seconds': round(s), **names.get(a, {'name': a, 'icon': ''})} for a, s in usage.items()),
                  key=lambda x: -x['seconds'])
    return {'day': d.isoformat(), 'total': round(sum(usage.values())), 'apps': apps, 'limits': _limits(db),
            'tracking': _setting(db, 'tracking', True)}


def day_detail(day=None, db=None):
    """One day: per-app totals, hourly distribution (minutes per hour), first/last use."""
    db = db or connect()
    d = _parse_day(day)
    start, end = _day_bounds(d)
    t = today(db, d.isoformat())
    quarters = [0.0] * 96              # 15-minute slots: the 96-dot ring
    for a, b in db.execute('SELECT start, end FROM segments WHERE end > ? AND start < ?', (start, end)):
        a, b = max(a, start), min(b, end)
        while a < b:
            q = int((a - start) // 900)
            if q >= 96:
                break
            nxt = min(b, start + (q + 1) * 900)
            quarters[q] += nxt - a
            a = nxt
    hours = [sum(quarters[i * 4:i * 4 + 4]) for i in range(24)]
    span = db.execute('SELECT MIN(start), MAX(end) FROM segments WHERE end > ? AND start < ?', (start, end)).fetchone()
    t['hours'] = [round(x / 60, 1) for x in hours]
    t['quarters'] = [round(x / 60, 1) for x in quarters]
    t['first'] = max(span[0], start) if span[0] else None
    t['last'] = min(span[1], end) if span[1] else None
    t['sessions'] = db.execute('SELECT COUNT(*) FROM segments WHERE end > ? AND start < ?', (start, end)).fetchone()[0]
    return t


def week(end_day=None, db=None):
    """Seven days ending at end_day: daily totals and per-app totals."""
    db = db or connect()
    last = _parse_day(end_day)
    days = []
    for i in range(6, -1, -1):
        d = last - timedelta(days=i)
        s, e = _day_bounds(d)
        u = _usage(db, s, e)
        days.append({'day': d.isoformat(), 'total': round(sum(u.values()))})
    s, _ = _day_bounds(last - timedelta(days=6))
    _, e = _day_bounds(last)
    names = _names(db)
    apps = sorted(({'app_id': a, 'seconds': round(x), **names.get(a, {'name': a, 'icon': ''})}
                   for a, x in _usage(db, s, e).items()), key=lambda x: -x['seconds'])
    tracked = [x['total'] for x in days if x['total'] > 0]
    first = db.execute('SELECT MIN(start) FROM segments').fetchone()[0]
    return {'days': days, 'apps': apps, 'average': round(sum(tracked) / len(tracked)) if tracked else 0,
            'tracking_since': first}


def overview(day=None, **_):
    db = connect()
    return {'today': day_detail(day, db), 'week': week(day, db), 'limits': _limits(db), 'names': _names(db),
            'retention_days': int(_setting(db, 'retention_days', DEFAULT_RETENTION_DAYS)),
            'tracking': _setting(db, 'tracking', True), 'db_path': str(DB_PATH)}


# ------------------------------------------------------------------ settings
def set_limit(app_id, minutes, enabled=True, **_):
    minutes = int(minutes)
    if not app_id or not 1 <= minutes <= 24 * 60:
        raise ValueError('limit must be between 1 minute and 24 hours')
    db = connect()
    with db:
        db.execute('INSERT INTO limits VALUES (?,?,?) ON CONFLICT(app_id) DO UPDATE SET minutes=excluded.minutes, enabled=excluded.enabled',
                   (app_id, minutes, int(bool(enabled))))
    return _limits(db)


def remove_limit(app_id, **_):
    db = connect()
    with db:
        db.execute('DELETE FROM limits WHERE app_id=?', (app_id,))
    return _limits(db)


def set_setting(key, value, **_):
    if key not in ('tracking', 'retention_days'):
        raise ValueError('unknown setting')
    if key == 'retention_days' and not 7 <= int(value) <= 3650:
        raise ValueError('keep history between 7 days and 10 years')
    db = connect()
    with db:
        db.execute('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', (key, json.dumps(value)))
    if key == 'retention_days':
        prune(db)
    return value


def delete_history(app_id=None, **_):
    """Delete recorded time (all, or for one app). Limits are kept."""
    db = connect()
    with db:
        if app_id:
            n = db.execute('DELETE FROM segments WHERE app_id=?', (app_id,)).rowcount
        else:
            n = db.execute('DELETE FROM segments').rowcount
    db.execute('VACUUM')
    return {'deleted': n}


# ------------------------------------------------------------------ daemon --
def daemon():
    """Line protocol for the shell extension: one JSON request per line on stdin,
    one JSON reply per line on stdout. Keeps the database open; exits on EOF."""
    db = connect()
    prune(db)
    last_prune = time.time()
    for line in sys.stdin:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get('id')
        try:
            cmd = req.get('cmd')
            if cmd == 'add':
                add_segments(req.get('segments', []), req.get('apps'), db)
                out = today(db)
            elif cmd == 'today':
                out = today(db)
            elif cmd == 'set-tracking':
                with db:
                    db.execute('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                               ('tracking', json.dumps(bool(req.get('value')))))
                out = today(db)
            else:
                raise ValueError(f'unknown command {cmd!r}')
            reply = {'id': rid, 'ok': True, 'data': out}
        except Exception as e:  # noqa: BLE001 — reported to the extension
            reply = {'id': rid, 'ok': False, 'error': str(e)}
        sys.stdout.write(json.dumps(reply) + '\n')
        sys.stdout.flush()
        if time.time() - last_prune > 6 * 3600:
            prune(db)
            last_prune = time.time()


API = {
    'wellbeing.overview': overview,
    'wellbeing.set_limit': set_limit,
    'wellbeing.remove_limit': remove_limit,
    'wellbeing.set_setting': set_setting,
    'wellbeing.delete_history': delete_history,
}
