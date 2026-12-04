/* FUSION_OS · Storage Manager front-end.
   Every number comes from backend/storage.py; nothing is deleted without the confirm dialog. */
const Storage = (() => {
  const CAT_OP = {apps: 1, documents: .82, downloads: .66, media: .52, personal: .4, caches: .3, temp: .24, system: .55};
  let root, data = null, tab = 'overview', cache = {}, selected = new Map(), scanTask = null;

  /* ---------- selection + tray ---------- */
  function key(a) { return JSON.stringify(a); }
  function toggle(action, bytes, label, on) {
    const k = key(action);
    on ? selected.set(k, {action, bytes, label}) : selected.delete(k);
    tray();
  }
  function isSel(action) { return selected.has(key(action)); }
  function tray() {
    const t = document.getElementById('tray');
    const n = selected.size, sum = [...selected.values()].reduce((s, x) => s + (x.bytes || 0), 0);
    t.replaceChildren(
      h('div', {}, h('div', {class: 'label'}, `${n} SELECTED`), h('div', {class: 'sum num'}, fmtBytes(sum))),
      h('div', {class: 'spacer'}),
      h('button', {class: 'ghost', onclick: () => { selected.clear(); tray(); render(); }}, 'Clear selection'),
      h('button', {class: 'primary', onclick: () => confirmClean([...selected.values()])}, 'Review & clean'));
    t.classList.toggle('show', n > 0 && location.hash.replace('#', '').startsWith('storage'));
  }
  function checkbox(action, bytes, label, disabled) {
    return h('input', {type: 'checkbox', class: 'check', checked: isSel(action), disabled,
      onchange: e => toggle(action, bytes, label, e.target.checked)});
  }

  /* ---------- confirm → progress → result ---------- */
  async function confirmClean(entries) {
    if (!entries.length) return;
    let desc;
    try { desc = await fusion.call('storage.describe', {actions: entries.map(e => e.action)}); }
    catch (e) { return toast(e.message); }
    const kinds = new Set(desc.map(d => d.kind));
    const rows = entries.map((e, i) => h('div', {class: 'confirm-row'},
      h('span', {class: 'tag ' + (desc[i].kind === 'trash' ? 'safe' : desc[i].kind === 'system' ? 'advanced' : '')},
        {trash: 'trash', delete: 'delete', system: 'admin', external: 'steam'}[desc[i].kind] || desc[i].kind),
      h('div', {}, h('div', {}, desc[i].text, e.bytes ? h('span', {class: 'dim'}, ' · ' + fmtBytes(e.bytes)) : null),
        desc[i].command ? h('div', {class: 'cmd', style: 'margin-top:6px'}, desc[i].command) : null)));
    const notes = [];
    if (kinds.has('trash')) notes.push(h('p', {class: 'note'}, 'Personal files go to the Trash — restore them from Files › Trash. Space is only freed once the Trash is emptied.'));
    if (kinds.has('delete')) notes.push(h('p', {class: 'warn'}, 'Items marked DELETE are removed permanently (caches and temp files are rebuilt automatically).'));
    if (kinds.has('system')) notes.push(h('p', {class: 'note'}, 'ADMIN items run through Ubuntu’s own tools; you will be asked for your password by the system (polkit).'));
    modal({title: 'Confirm cleanup', body: [...rows, ...notes], actions: [
      {label: 'Cancel', class: 'ghost', onclick: c => c()},
      {label: `Clean ${entries.length} item${entries.length > 1 ? 's' : ''}`, class: kinds.has('delete') || kinds.has('system') ? 'danger' : 'primary',
        onclick: c => { c(); runClean(entries); }},
    ]});
  }

  function runClean(entries) {
    const ld = dotLoader(220, 'CLEANING');
    const path = h('div', {class: 'loader-path'}, '');
    ld.el.append(path);
    const task = fusion.call('storage.cleanup', {actions: entries.map(e => e.action)});
    const cancelBtn = {label: 'Cancel', class: '', onclick: () => { fusion.cancel(task); ld.set('CANCELLING'); }};
    const m = modal({title: 'Cleaning', body: [ld.el], actions: [cancelBtn]});
    const onEv = d => { ld.progress((d.index + .5) / d.total); ld.set(`${d.index + 1} / ${d.total}`); path.textContent = d.text; };
    fusion.on('storage-clean', onEv);
    task.then(res => {
      ld.stop();
      const rows = res.results.map(r => h('div', {class: 'res-row'},
        h('span', {}, entries.find(e => key(e.action) === key(r.action))?.label || r.action.type),
        h('span', {}, r.error ? h('span', {class: 'dim'}, r.error + '  ') : null, h('span', {class: 'st ' + r.status}, r.status))));
      m.el.querySelector('h2').textContent = 'Done';
      m.el.querySelector('.body').replaceChildren(
        h('div', {class: 'result'}, h('div', {class: 'label'}, 'RECOVERED'), h('div', {class: 'big num'}, fmtBytes(res.recovered)),
          res.moved_to_trash ? h('div', {class: 'dim'}, `${fmtBytes(res.moved_to_trash)} moved to the Trash — empty it to free that space`) : null),
        ...rows);
      m.el.querySelector('.foot').replaceChildren(h('button', {class: 'primary', onclick: () => { m.close(); rescan(); }}, 'Close'));
      res.results.forEach(r => { if (r.status === 'done') selected.delete(key(r.action)); });
      tray();
    }).catch(e => { ld.stop(); m.close(); toast('Cleanup stopped: ' + e.message); });
  }

  /* ---------- disk ring: 96 dots = the disk, filled per category ---------- */
  function diskRing(d) {
    const wrap = h('div', {class: 'ring-wrap'});
    const svg = svgEl('svg', {viewBox: '-210 -210 420 420', width: 360, height: 360});
    const g = svgEl('g', {}, svg);
    glyphRings(g, .8);
    const N = 96, total = d.disk.total, cats = d.categories.filter(c => c.bytes > 0);
    let acc = 0;
    const owner = [];
    cats.forEach(c => { const a = Math.round((acc + c.bytes) / total * N); for (let i = owner.length; i < a; i++) owner.push(c.id); acc += c.bytes; });
    const dots = [];
    for (let i = 0; i < N; i++) {
      const a = rad(i * 360 / N - 90);
      const c = svgEl('circle', {cx: 186 * Math.cos(a), cy: 186 * Math.sin(a), r: 2, fill: '#fff', opacity: .12}, g);
      dots.push(c);
      const cid = owner[i];
      if (cid) c.animate([{opacity: .12, r: 2}, {opacity: CAT_OP[cid], r: 3.2}],
        {duration: 500, delay: 300 + i * 14, fill: 'forwards', easing: 'cubic-bezier(.2,.8,.2,1)'});
    }
    const pct = d.disk.used / d.disk.total;
    wrap.append(svg, h('div', {class: 'ring-center'},
      h('div', {class: 'label'}, 'USED'), h('div', {class: 'big num'}, fmtBytes(d.disk.used)),
      h('div', {class: 'label of'}, `OF ${fmtBytes(d.disk.total)} · ${Math.round(pct * 100)}%`),
      h('div', {class: 'free num'}, `${fmtBytes(d.disk.available)} free`)));
    wrap.highlight = cid => dots.forEach((c, i) => c.style.opacity = cid && owner[i] !== cid ? .08 : '');
    return wrap;
  }

  /* ---------- views ---------- */
  function header() {
    return h('header', {class: 'page'},
      h('div', {}, h('h1', {}, 'STORAGE'),
        h('div', {class: 'label sub'}, data ? `${data.stats.files.toLocaleString()} FILES SCANNED IN ${data.stats.seconds} S` : 'ANALYSING')),
      h('div', {class: 'row'}, h('button', {onclick: rescan, disabled: !data}, 'Rescan')));
  }
  const TABS = [['overview', 'Overview'], ['large', 'Large items'], ['dups', 'Duplicates'], ['caches', 'Caches & temp'],
    ['apps', 'Applications'], ['leftovers', 'Leftovers']];
  function tabs() {
    return h('div', {class: 'tabs'}, TABS.map(([id, label]) => h('button', {class: tab === id ? 'active' : '',
      onclick: () => { tab = id; render(); }}, label)));
  }

  function viewOverview() {
    const ring = diskRing(data);
    const used = data.disk.used || 1;
    const cats = h('div', {class: 'cats'}, data.categories.map(c => {
      const row = h('div', {class: 'cat', onmouseenter: () => ring.highlight(c.id), onmouseleave: () => ring.highlight(null),
        onclick: () => row.classList.toggle('open')},
        h('span', {class: 'sw', style: `opacity:${CAT_OP[c.id]}`}),
        h('div', {}, h('div', {class: 'name'}, c.label), h('div', {class: 'desc'}, c.desc)),
        h('div', {class: 'bytes num'}, fmtBytes(c.bytes)),
        h('div', {class: 'bar'}, h('i', {style: `width:${Math.max(.4, c.bytes / used * 100)}%;opacity:${CAT_OP[c.id]}`})),
        h('div', {class: 'parts'}, c.parts.slice(0, 10).map(p => h('div', {}, h('span', {}, tilde(p.label)), h('span', {class: 'num'}, fmtBytes(p.bytes))))));
      return row;
    }));
    const recs = data.recommendations;
    const group = (lvl, title, sub) => {
      const list = recs.filter(r => r.level === lvl);
      if (!list.length) return null;
      return [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, title), h('span', {class: 'label'}, sub)),
        h('div', {class: 'list'}, list.map(r => h('div', {class: 'item rec'},
          r.action.type === 'review' ? h('span') : checkbox(r.action, r.bytes, r.title, false),
          h('div', {class: 'main'}, h('div', {class: 'title'}, r.title, h('span', {class: 'tag ' + r.level}, r.level)), h('div', {class: 'meta'}, r.detail)),
          h('div', {class: 'size num'}, fmtBytes(r.bytes)),
          h('div', {class: 'actions'}, r.action.type === 'review' ? h('button', {class: 'small', onclick: () => { tab = r.action.tab; render(); }}, 'Review') : null))))];
    };
    const any = recs.length > 0;
    return [h('div', {class: 'ov fadein'}, ring, cats),
      any ? group('safe', 'SAFE CLEANUP', 'REBUILT OR RE-DOWNLOADED AUTOMATICALLY') : h('div', {class: 'empty'}, 'NOTHING TO CLEAN — YOUR DISK IS TIDY'),
      group('advanced', 'ADVANCED', 'SYSTEM ITEMS · NEEDS YOUR PASSWORD'),
      group('review', 'REVIEW', 'YOUR FILES — DECIDE YOURSELF')];
  }

  function fileRow(f, sub) {
    const act = {type: 'trash-path', path: f.path, bytes: f.bytes};
    return h('div', {class: 'item'}, checkbox(act, f.bytes, tilde(f.path)),
      h('div', {class: 'main'}, h('div', {class: 'title'}, f.path.split('/').pop()), h('div', {class: 'meta'}, sub || tilde(f.path))),
      h('div', {class: 'size num'}, fmtBytes(f.bytes)),
      h('div', {class: 'actions'}, h('button', {class: 'small ghost', onclick: () => fusion.call('storage.reveal', {path: f.path})}, 'Show')));
  }

  let largeMode = 'files';
  function viewLarge() {
    const files = data.large_files, folders = data.large_folders;
    const f = h('div', {class: 'filters'},
      h('button', {class: 'small ' + (largeMode === 'files' ? 'on' : ''), onclick: () => { largeMode = 'files'; render(); }}, `Files ≥ 100 MB · ${files.length}`),
      h('button', {class: 'small ' + (largeMode === 'folders' ? 'on' : ''), onclick: () => { largeMode = 'folders'; render(); }}, `Folders ≥ 200 MB · ${folders.length}`));
    const note = h('p', {class: 'note'}, 'Selected items are moved to the Trash, never deleted directly. System folders and your standard folders themselves cannot be selected.');
    if (largeMode === 'files')
      return [f, note, files.length ? h('div', {class: 'list fadein'}, files.map(x => fileRow(x, `${tilde(x.path)} · modified ${ago(x.mtime)}`)))
        : h('div', {class: 'empty'}, 'NO FILES OVER 100 MB')];
    return [f, note, h('div', {class: 'list fadein'}, folders.map(x => h('div', {class: 'item'}, h('span'),
      h('div', {class: 'main', style: `padding-left:${(x.depth - 1) * 18}px`}, h('div', {class: 'title'}, tilde(x.path))),
      h('div', {class: 'size num'}, fmtBytes(x.bytes)),
      h('div', {class: 'actions'}, h('button', {class: 'small ghost', onclick: () => fusion.call('storage.reveal', {path: x.path})}, 'Open')))))];
  }

  function viewDups() {
    const d = cache.dups;
    if (!d) {
      const box = h('div', {});
      box.append(h('p', {class: 'note'}, `${data.dup_candidates.toLocaleString()} files of 1 MB or more share a size with another file. Comparing their contents (BLAKE2 hash) reads them from disk.`),
        h('button', {class: 'primary', onclick: () => loadTab('dups', 'storage.duplicates', 'storage-dups', 'COMPARING')}, 'Find duplicates'));
      return [box];
    }
    if (!d.groups.length) return [h('div', {class: 'empty'}, `NO DUPLICATES · ${d.checked} FILES COMPARED`)];
    return [h('p', {class: 'note'}, `${d.groups.length} sets of identical files · ${fmtBytes(d.wasted)} could be recovered. The oldest copy is kept unselected; pick the copies you don't need.`),
      ...d.groups.map(g => h('div', {class: 'group fadein'},
        h('div', {class: 'group-h'}, h('span', {class: 'label'}, `${g.files.length} COPIES · ${fmtBytes(g.size)} EACH`), h('span', {class: 'dim num'}, fmtBytes(g.wasted) + ' extra')),
        g.files.map((f, i) => fileRow({path: f.path, bytes: g.size}, (i === 0 ? 'oldest · ' : '') + `${tilde(f.path)} · ${ago(f.mtime)}`))))];
  }

  function viewCaches() {
    const fnd = data.findings;
    const caches = data.caches;
    const rows = caches.map(c => {
      const act = {type: 'clear-cache', paths: [c.path]};
      const why = c.running ? 'app is running — close it first' : c.supported ? 'rebuilt automatically' : 'unknown cache — app may need to rebuild it';
      return h('div', {class: 'item'}, checkbox(act, c.bytes, c.name, c.running),
        h('div', {class: 'main'}, h('div', {class: 'title'}, c.name), h('div', {class: 'meta'}, `${tilde(c.path)} · ${why}`)),
        h('div', {class: 'size num'}, fmtBytes(c.bytes)), h('div', {class: 'actions'}));
    });
    const sys = [
      ['Trash', fnd.trash, {type: 'empty-trash'}, 'Files you deleted earlier', 'delete'],
      ['Old temporary files', fnd.temp_files.bytes, {type: 'user-temp'}, `${fnd.temp_files.count} of your files in /tmp and /var/tmp older than 7 days`, 'delete'],
      ['Downloaded package archives', fnd.apt_archives.bytes, {type: 'apt-clean'}, `${fnd.apt_archives.count} .deb files in /var/cache/apt`, 'admin'],
      ['Crash reports', fnd.crash_reports.bytes, {type: 'crash-reports'}, `${fnd.crash_reports.items.length} reports in /var/crash`, 'admin'],
      ['System logs above 200 MB', Math.max(0, fnd.journal - 200e6), {type: 'journal-vacuum'}, `journal is ${fmtBytes(fnd.journal)}`, 'admin'],
    ].filter(x => x[1] > 0).map(([t, b, a, m, k]) => h('div', {class: 'item'}, checkbox(a, b, t),
      h('div', {class: 'main'}, h('div', {class: 'title'}, t, ' ', h('span', {class: 'tag ' + (k === 'admin' ? 'advanced' : '')}, k)), h('div', {class: 'meta'}, m)),
      h('div', {class: 'size num'}, fmtBytes(b)), h('div', {class: 'actions'})));
    return [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'TEMPORARY & SYSTEM')),
      sys.length ? h('div', {class: 'list'}, sys) : h('div', {class: 'empty'}, 'NOTHING HERE'),
      h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'APP CACHES'), h('span', {class: 'label'}, `${caches.length} FOLDERS`)),
      caches.length ? h('div', {class: 'list'}, rows) : h('div', {class: 'empty'}, 'NO CACHES')];
  }

  let appFilter = 'all';
  function viewApps() {
    const d = cache.apps;
    if (!d) return [];
    const list = d.apps.filter(a => appFilter === 'all' || (appFilter === 'unused' && a.unused) || a.kind === appFilter);
    const counts = k => d.apps.filter(a => k === 'unused' ? a.unused : a.kind === k).length;
    const f = h('div', {class: 'filters'}, [['all', 'All', d.apps.length], ['unused', 'Unused 60+ days', counts('unused')],
      ['deb', 'Deb', counts('deb')], ['snap', 'Snap', counts('snap')], ['flatpak', 'Flatpak', counts('flatpak')], ['steam', 'Steam', counts('steam')]]
      .filter(x => x[2] || x[0] === 'all').map(([id, l, n]) => h('button', {class: 'small ' + (appFilter === id ? 'on' : ''), onclick: () => { appFilter = id; render(); }}, `${l} · ${n}`)));
    return [f, h('p', {class: 'note'}, d.tracking_note + ' "Never" means not opened through GNOME since tracking began.'),
      h('div', {class: 'list fadein'}, list.map(a => h('div', {class: 'item app'}, h('span', {class: 'tag'}, a.kind),
        h('div', {class: 'main'}, h('div', {class: 'title'}, a.name, a.unused ? h('span', {class: 'tag advanced', style: 'margin-left:10px'}, 'unused') : null),
          h('div', {class: 'meta'}, `${a.package} · last used ${ago(a.last_used)}` + (a.data_bytes ? ` · data ${fmtBytes(a.data_bytes)}` : ''))),
        h('div', {class: 'size num'}, fmtBytes(a.bytes + a.data_bytes)),
        h('div', {class: 'actions'}, a.protected ? h('span', {class: 'label faint'}, 'SYSTEM') :
          h('button', {class: 'small', onclick: () => uninstall(a)}, 'Uninstall')))))];
  }

  async function uninstall(a) {
    const body = [h('p', {}, `${a.name} · ${fmtBytes(a.bytes)}`)];
    let ok = true;
    if (a.kind === 'deb') {
      const sim = await fusion.call('storage.simulate_uninstall', {name: a.package}).catch(e => ({error: e.message, removes: []}));
      if (sim.error) { ok = false; body.push(h('p', {class: 'warn'}, sim.error)); }
      else if (sim.blocked) { ok = false; body.push(h('p', {class: 'warn'}, `Blocked: this would also remove ${sim.blocked_by.join(', ')}, which the desktop needs.`)); }
      else body.push(h('div', {class: 'label'}, `APT WOULD REMOVE ${sim.removes.length} PACKAGE${sim.removes.length > 1 ? 'S' : ''}`),
        h('div', {class: 'cmd'}, sim.removes.join('  ')));
    }
    if (a.data_bytes) body.push(h('p', {class: 'note'}, `Its data (${fmtBytes(a.data_bytes)}) is ${a.kind === 'snap' ? 'kept as a snapshot by snapd' : 'kept'}; remove it later from Leftovers.`));
    const action = a.uninstall;
    if (!ok) return modal({title: 'Uninstall', body, actions: [{label: 'Close', class: 'primary', onclick: c => c()}]});
    modal({title: 'Uninstall', body, actions: [{label: 'Cancel', class: 'ghost', onclick: c => c()},
      {label: 'Continue', class: 'primary', onclick: c => { c(); confirmClean([{action, bytes: a.bytes, label: 'Uninstall ' + a.name}]).then(() => { cache.apps = null; }); }}]});
  }

  function viewLeftovers() {
    const d = cache.leftovers;
    if (!d) return [];
    if (!d.items.length) return [h('div', {class: 'empty'}, 'NO LEFTOVERS FOUND')];
    const grp = c => d.items.filter(i => i.confidence === c).map(i => h('div', {class: 'item'}, checkbox(i.action, i.bytes, tilde(i.path)),
      h('div', {class: 'main'}, h('div', {class: 'title'}, tilde(i.path)), h('div', {class: 'meta'}, i.reason)),
      h('div', {class: 'size num'}, i.bytes ? fmtBytes(i.bytes) : '—'),
      h('div', {class: 'actions'}, i.path.startsWith('/') ? h('button', {class: 'small ghost', onclick: () => fusion.call('storage.reveal', {path: i.path})}, 'Open') : null)));
    const certain = grp('certain'), possible = grp('possible');
    return [certain.length ? [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'FROM REMOVED APPS'), h('span', {class: 'label'}, 'CERTAIN')), h('div', {class: 'list'}, certain)] : null,
      possible.length ? [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'POSSIBLY UNUSED'), h('span', {class: 'label'}, 'NAME MATCHES NO INSTALLED APP — CHECK BEFORE REMOVING')),
        h('div', {class: 'list'}, possible)] : null,
      h('p', {class: 'note', style: 'margin-top:18px'}, 'Folders go to the Trash. Package leftovers are purged with apt (admin).')];
  }

  /* ---------- loading ---------- */
  function loading(label, evName) {
    const ld = dotLoader(260, label);
    const p = h('div', {class: 'loader-path'});
    ld.el.append(p);
    const cancelBtn = h('button', {onclick: () => { if (scanTask) fusion.cancel(scanTask); ld.set('CANCELLING'); }}, 'Cancel');
    ld.el.append(cancelBtn);
    fusion.on(evName, d => {
      if (!ld.el.isConnected) return;
      if (d.total) { ld.progress(d.done / d.total); ld.set(`${label} · ${d.done} / ${d.total}`); }
      else ld.set(`${label} · ${(d.files || 0).toLocaleString()} FILES`);
      p.textContent = d.path || '';
    });
    return ld;
  }

  async function loadTab(id, method, ev, label) {
    const ld = loading(label, ev);
    root.querySelector('#tab-body').replaceChildren(ld.el);
    scanTask = fusion.call(method);
    try { cache[id] = await scanTask; }
    catch (e) { toast(e.message === 'cancelled' ? 'Cancelled' : e.message); }
    finally { ld.stop(); scanTask = null; }
    if (tab === id) render();
  }

  async function rescan() {
    data = null; cache = {};
    selected.clear(); tray();
    root.replaceChildren(header());
    const ld = loading('SCANNING', 'storage-scan');
    root.append(ld.el);
    scanTask = fusion.call('storage.overview');
    try { data = await scanTask; }
    catch (e) {
      ld.stop(); scanTask = null;
      root.replaceChildren(header(), h('div', {class: 'empty'}, e.message === 'cancelled' ? 'SCAN CANCELLED' : e.message),
        h('div', {style: 'text-align:center'}, h('button', {onclick: rescan}, 'Scan')));
      return;
    }
    ld.stop(); scanTask = null;
    render();
  }

  function render() {
    if (!data) return;
    const body = h('div', {id: 'tab-body'});
    root.replaceChildren(header(), tabs(), body);
    if (tab === 'overview') {
      const [top, ...rest] = viewOverview();
      root.querySelector('.tabs').before(top);
      body.append(...rest.flat(2).filter(Boolean));
    } else if (tab === 'apps' && !cache.apps) return loadTab('apps', 'storage.applications', 'storage-apps', 'READING APPS');
    else if (tab === 'leftovers' && !cache.leftovers) return loadTab('leftovers', 'storage.leftovers', 'storage-left', 'LOOKING FOR LEFTOVERS');
    else body.append(...({large: viewLarge, dups: viewDups, caches: viewCaches, apps: viewApps, leftovers: viewLeftovers}[tab]()).flat(2).filter(Boolean));
    tray();
  }

  return {
    mount(el) {
      root = el;
      if (data) render(); else rescan();
    },
  };
})();
