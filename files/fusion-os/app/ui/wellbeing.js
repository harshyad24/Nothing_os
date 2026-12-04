/* FUSION_OS · Wellbeing details page. Data: backend/wellbeing.py (local SQLite). */
const Wellbeing = (() => {
  let root, day = null, data = null;
  const localISO = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const todayISO = () => localISO(new Date());
  function dur(s) {
    s = Math.round(s || 0);
    const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60);
    return hh ? (mm ? `${hh} h ${mm} m` : `${hh} h`) : mm ? `${mm} m` : s ? '< 1 m' : '0 m';
  }
  const clock = ts => ts ? new Date(ts * 1000).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : '—';
  const dayLabel = d => d === todayISO() ? 'TODAY' : new Date(d + 'T12:00').toLocaleDateString([], {weekday: 'long', day: 'numeric', month: 'short'}).toUpperCase();

  /* 96-dot ring: the day, one dot per 15 minutes, brightness = minutes used in that slot */
  function dayRing(t) {
    const wrap = h('div', {class: 'ring-wrap'});
    const svg = svgEl('svg', {viewBox: '-210 -210 420 420', width: 360, height: 360});
    const g = svgEl('g', {}, svg);
    glyphRings(g, .8);
    const now = new Date(), isToday = t.day === todayISO();
    const nowQ = isToday ? now.getHours() * 4 + Math.floor(now.getMinutes() / 15) : -1;
    t.quarters.forEach((m, i) => {
      const a = rad(i * 360 / 96 - 90), on = m > 0;
      const c = svgEl('circle', {cx: 186 * Math.cos(a), cy: 186 * Math.sin(a), r: 2, fill: i === nowQ ? '#D71921' : '#fff', opacity: .12}, g);
      c.animate([{opacity: .12, r: 2}, {opacity: i === nowQ ? 1 : on ? .25 + .75 * clamp(m / 15) : .12, r: on || i === nowQ ? 3.2 : 2}],
        {duration: 500, delay: 200 + i * 10, fill: 'forwards', easing: 'cubic-bezier(.2,.8,.2,1)'});
    });
    for (const [hh, lbl] of [[0, '00'], [6, '06'], [12, '12'], [18, '18']]) {
      const a = rad(hh * 15 - 90);
      const tx = svgEl('text', {x: 206 * Math.cos(a), y: 206 * Math.sin(a) + 3, fill: '#4a4a4a', 'font-size': 9, 'text-anchor': 'middle',
        'font-family': 'Ubuntu', 'letter-spacing': 1}, g);
      tx.textContent = lbl;
    }
    wrap.append(svg, h('div', {class: 'ring-center'},
      h('div', {class: 'label'}, dayLabel(t.day)), h('div', {class: 'big num'}, dur(t.total)),
      h('div', {class: 'label of'}, 'ACTIVE SCREEN TIME'),
      h('div', {class: 'free num'}, t.first ? `${clock(t.first)} – ${clock(t.last)}` : 'nothing recorded')));
    return wrap;
  }

  function weekChart(w) {
    const max = Math.max(3600, ...w.days.map(d => d.total));
    const rows = 12;
    const cols = w.days.map(d => {
      const n = Math.round(d.total / max * rows);
      const sel = d.day === data.today.day;
      return h('div', {class: 'wk-col' + (sel ? ' sel' : ''), onclick: () => load(d.day), title: dur(d.total)},
        h('div', {class: 'wk-dots'}, Array.from({length: rows}, (_, i) => h('i', {class: rows - i <= n ? 'on' : ''}))),
        h('div', {class: 'wk-val num'}, d.total ? dur(d.total) : '—'),
        h('div', {class: 'label wk-day'}, new Date(d.day + 'T12:00').toLocaleDateString([], {weekday: 'short'})));
    });
    return h('div', {class: 'week'}, h('div', {class: 'row'}, h('span', {class: 'label bright'}, 'LAST 7 DAYS'), h('span', {class: 'spacer'}),
      h('span', {class: 'label'}, `AVERAGE ${dur(w.average)}`)), h('div', {class: 'wk-cols'}, cols));
  }

  function appList(apps, limits) {
    if (!apps.length) return h('div', {class: 'empty'}, 'NO APP USE RECORDED');
    const top = apps[0].seconds || 1;
    return h('div', {class: 'list fadein'}, apps.map(a => {
      const lim = limits[a.app_id];
      const over = lim?.enabled && a.seconds >= lim.minutes * 60;
      return h('div', {class: 'item wb-item'},
        h('span', {class: 'wb-dot', style: `opacity:${.25 + .75 * a.seconds / top}`}),
        h('div', {class: 'main'}, h('div', {class: 'title'}, a.name || a.app_id),
          h('div', {class: 'meta'}, lim ? `Daily limit ${dur(lim.minutes * 60)}${lim.enabled ? '' : ' (off)'}` : 'No limit'),
          h('div', {class: 'wb-bar'}, h('i', {style: `width:${a.seconds / top * 100}%`}))),
        h('div', {class: 'size num' + (over ? ' over' : '')}, dur(a.seconds)),
        h('div', {class: 'actions'}, h('button', {class: 'small', onclick: () => limitDialog(a, lim)}, lim ? 'Edit limit' : 'Set limit')));
    }));
  }

  function limitDialog(a, lim) {
    let minutes = lim?.minutes || 60;
    const val = h('div', {class: 'big-val num'}, dur(minutes * 60));
    const presets = [15, 30, 45, 60, 90, 120, 180, 240];
    const set = m => { minutes = clamp(m, 5, 1440); val.textContent = dur(minutes * 60); };
    const body = [h('p', {class: 'note'}, `You get a notification 5 minutes before and when ${a.name} reaches the limit, with a button to close it. The app is never closed by itself.`),
      h('div', {class: 'lim-row'}, h('button', {class: 'small', onclick: () => set(minutes - 5)}, '−5 m'), val, h('button', {class: 'small', onclick: () => set(minutes + 5)}, '+5 m')),
      h('div', {class: 'filters', style: 'justify-content:center'}, presets.map(p => h('button', {class: 'small', onclick: () => set(p)}, dur(p * 60))))];
    const actions = [{label: 'Cancel', class: 'ghost', onclick: c => c()}];
    if (lim) actions.unshift({label: 'Remove limit', class: 'ghost', onclick: c => fusion.call('wellbeing.remove_limit', {app_id: a.app_id}).then(() => { c(); load(day); toast('Limit removed'); })});
    actions.push({label: 'Save', class: 'primary', onclick: c => fusion.call('wellbeing.set_limit', {app_id: a.app_id, minutes, enabled: true})
      .then(() => { c(); load(day); toast(`${a.name}: ${dur(minutes * 60)} a day`); }).catch(e => toast(e.message))});
    modal({title: `Limit · ${a.name}`, body, actions});
  }

  function privacy() {
    const ret = h('select', {class: 'sel', onchange: e => fusion.call('wellbeing.set_setting', {key: 'retention_days', value: +e.target.value}).then(() => toast('Saved'))},
      [30, 90, 180, 365].map(d => h('option', {value: d, selected: d === data.retention_days}, `${d} days`)));
    const track = h('input', {type: 'checkbox', class: 'check', checked: data.tracking,
      onchange: e => fusion.call('wellbeing.set_setting', {key: 'tracking', value: e.target.checked})
        .then(() => toast(e.target.checked ? 'Tracking on' : 'Tracking paused. The tile picks this up within a minute.'))});
    return h('div', {class: 'privacy'},
      h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'PRIVACY')),
      h('div', {class: 'item', style: 'grid-template-columns:22px 1fr auto'}, track, h('div', {class: 'main'}, h('div', {class: 'title'}, 'Record app usage'),
        h('div', {class: 'meta'}, 'Also available as the Wellbeing tile switch in Quick Settings'))),
      h('div', {class: 'item', style: 'grid-template-columns:22px 1fr auto'}, h('span'), h('div', {class: 'main'}, h('div', {class: 'title'}, 'Keep history for'),
        h('div', {class: 'meta'}, 'Older records are deleted automatically')), ret),
      h('div', {class: 'item', style: 'grid-template-columns:22px 1fr auto'}, h('span'), h('div', {class: 'main'}, h('div', {class: 'title'}, 'Delete all recorded time'),
        h('div', {class: 'meta'}, 'Limits are kept')), h('button', {class: 'small', onclick: () => modal({title: 'Delete history', body: [h('p', {}, 'All recorded screen time will be permanently deleted. This cannot be undone.')],
          actions: [{label: 'Cancel', class: 'ghost', onclick: c => c()}, {label: 'Delete', class: 'danger', onclick: c => fusion.call('wellbeing.delete_history').then(r => { c(); toast(`Deleted ${r.deleted} records`); load(day); })}]})}, 'Delete')),
      h('p', {class: 'note', style: 'margin-top:14px'}, `Stored only on this computer in ${tilde(data.db_path)}: app name and start/end times, no window titles, no websites, no content. Idle time (2 minutes without input, unless a video or game is playing) and the lock screen are not counted. GNOME's own Screen Time & Breaks settings keep working alongside.`));
  }

  function render() {
    const t = data.today;
    const prev = new Date(t.day + 'T12:00'); prev.setDate(prev.getDate() - 1);
    const next = new Date(t.day + 'T12:00'); next.setDate(next.getDate() + 1);
    const isToday = t.day === todayISO();
    root.replaceChildren(...[
      h('header', {class: 'page'}, h('div', {}, h('h1', {}, 'WELLBEING'),
        h('div', {class: 'label sub'}, data.tracking ? 'PER-APP ACTIVE SCREEN TIME · IDLE EXCLUDED' : 'TRACKING PAUSED')),
        h('div', {class: 'row'}, h('button', {class: 'small', onclick: () => load(localISO(prev))}, '‹'),
          h('button', {class: 'small', disabled: isToday, onclick: () => load(isToday ? null : localISO(next))}, '›'),
          h('button', {class: 'small', disabled: isToday, onclick: () => load(null)}, 'Today'))),
      h('div', {class: 'ov fadein'}, dayRing(t), weekChart(data.week)),
      h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'APPS'), h('span', {class: 'label'}, `${dayLabel(t.day)} · ${t.apps.length} APPS · ${t.sessions} SESSIONS`)),
      appList(t.apps, data.limits),
      data.week.apps.length ? [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'THIS WEEK')),
        appList(data.week.apps.slice(0, 8), data.limits)] : null,
      privacy()].flat().filter(Boolean));
  }

  async function load(d) {
    day = d;
    try { data = await fusion.call('wellbeing.overview', {day: d}); }
    catch (e) { root.replaceChildren(h('div', {class: 'empty'}, e.message)); return; }
    if (root.isConnected) render();
  }

  return {mount(el) { root = el; root.replaceChildren(dotLoader(260, 'LOADING').el); load(null); }};
})();
