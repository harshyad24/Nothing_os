/* FUSION_OS · GPU details page. Data: backend/gpu.py. */
const Gpu = (() => {
  let root, timer = null, apps = null, filter = 'useful', st = null;

  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  function card(title, value, rows, frac) {
    const dots = h('div', {class: 'gpu-dots'}, Array.from({length: 40}, (_, i) => h('i', {class: i < Math.round(frac * 40) ? 'on' : ''})));
    return h('div', {class: 'gpu-card'}, h('div', {class: 'row'}, h('span', {class: 'label bright'}, title), h('span', {class: 'spacer'}), h('span', {class: 'gpu-val num'}, value)),
      dots, h('div', {class: 'gpu-rows'}, rows.filter(Boolean).map(([k, v]) => h('div', {}, h('span', {class: 'dim'}, k), h('span', {class: 'num'}, v)))));
  }

  function statusCards() {
    const nv = st.nvidia, intel = st.intel_freq;
    const nvCard = st.nvidia_runtime !== 'active'
      ? card('NVIDIA RTX 2060', 'ASLEEP', [['State', 'Powered off: saves battery'], ['Wakes up', 'when an app is opened on it']], 0)
      : nv ? card(nv.name || 'NVIDIA RTX', `${Math.round(nv.util ?? 0)} %`, [
        ['Temperature', nv.temp != null ? `${Math.round(nv.temp)} °C` : '—'],
        ['Video memory', nv.mem_used != null ? `${Math.round(nv.mem_used)} / ${Math.round(nv.mem_total)} MiB` : '—'],
        ['Power', nv.power != null ? `${nv.power.toFixed(1)} W` : '—'],
        ['Clock', nv.clock != null ? `${nv.clock} / ${nv.clock_max} MHz` : '—'],
        ['Performance state', nv.pstate || '—'], ['Driver', nv.driver]], (nv.util ?? 0) / 100)
        : card('NVIDIA RTX', 'ON', [['Stats', 'nvidia-smi did not answer']], 0);
    const inCard = card('INTEL UHD 630', intel ? `${intel.cur} MHz` : '—', [['Role', 'desktop and all apps by default'], intel && ['Max clock', `${intel.max} MHz`]],
      intel ? intel.cur / intel.max : 0);
    const procs = (nv?.processes || []).map(p => h('div', {class: 'item', style: 'grid-template-columns:70px 1fr auto'},
      h('span', {class: 'tag'}, p.type), h('div', {class: 'main'}, h('div', {class: 'title'}, p.name === 'gnome-shell' ? 'GNOME Shell (desktop)' : p.name), h('div', {class: 'meta'}, `PID ${p.pid}`)),
      h('div', {class: 'size num'}, p.memory_mib != null ? `${p.memory_mib} MiB` : '')));
    return [h('div', {class: 'gpu-grid'}, inCard, nvCard),
      st.awake_reasons.length ? h('p', {class: 'note'}, 'RTX is awake because ' + st.awake_reasons.join('; ') + '.') : null,
      procs.length ? [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'USING THE RTX NOW')), h('div', {class: 'list'}, procs)] : null];
  }

  function profiles() {
    const cur = apps?.profile || st.profile;
    return [h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'PROFILE'), h('span', {class: 'label'}, `POWER MODE NOW: ${(st.power_profile || '—').toUpperCase()}`)),
      h('div', {class: 'gpu-profiles'}, Object.entries(st.profiles).map(([id, p]) => h('button', {class: 'gpu-prof' + (id === cur ? ' on' : ''),
        onclick: () => fusion.call('gpu.set_profile', {name: id}).then(r => { toast(r.errors.length ? r.errors.join(' · ') : `${p.label}: ${r.note}`); refreshAll(); }).catch(e => toast(e.message))},
        h('div', {class: 'gp-t'}, p.label), h('div', {class: 'gp-d'}, p.text))))];
  }

  function appRows() {
    if (!apps) return h('div', {class: 'empty'}, 'LOADING APPS');
    const list = apps.apps.filter(a => filter === 'all' || (filter === 'rtx' ? a.effective === 'discrete' : a.hint !== 'none' || a.effective === 'discrete' || a.choice !== 'default'));
    const f = h('div', {class: 'filters'}, [['useful', 'Games, 3D & media'], ['rtx', 'On the RTX'], ['all', 'All apps']].map(([id, l]) =>
      h('button', {class: 'small ' + (filter === id ? 'on' : ''), onclick: () => { filter = id; renderApps(); }}, l)));
    const seg = a => h('div', {class: 'seg'}, [['default', `Default · ${a.default === 'discrete' ? 'RTX' : 'Intel'}`], ['integrated', 'Intel'], ['discrete', 'RTX']].map(([m, l]) =>
      h('button', {class: 'small' + (a.choice === m ? ' on' : ''), disabled: a.user_file,
        onclick: () => fusion.call('gpu.set_app', {app_id: a.id, mode: m}).then(r => { toast(`${a.name}: ${l}. ${r.note}`); loadApps(); }).catch(e => toast(e.message))}, l)));
    return [f, h('div', {class: 'list'}, list.map(a => h('div', {class: 'item gpu-app'},
      h('span', {class: 'tag ' + (a.effective === 'discrete' ? 'advanced' : '')}, a.effective === 'discrete' ? 'RTX' : 'INTEL'),
      h('div', {class: 'main'}, h('div', {class: 'title'}, a.name),
        h('div', {class: 'meta'}, a.hint_text + (a.compute ? ` · Compute: ${a.compute}` : '') + (a.user_file ? ' · has your own launcher file, left untouched' : ''))),
      seg(a))))];
  }

  let appsBox;
  function renderApps() { if (appsBox) appsBox.replaceChildren(...[appRows()].flat(2).filter(Boolean)); }
  async function loadApps() { try { apps = await fusion.call('gpu.apps'); } catch (e) { toast(e.message); } renderApps(); }

  let statusBox, profileBox;
  async function poll() {
    try { st = await fusion.call('gpu.status'); } catch (e) { return; }
    if (!root.isConnected) return stop();
    if (!statusBox) render();
    statusBox.replaceChildren(...statusCards().flat(2).filter(Boolean));
    profileBox.replaceChildren(...profiles());
  }
  function refreshAll() { loadApps().then(poll); }

  function render() {
    statusBox = h('div', {}); profileBox = h('div', {}); appsBox = h('div', {});
    root.replaceChildren(
      h('header', {class: 'page'}, h('div', {}, h('h1', {}, 'GPU'),
        h('div', {class: 'label sub'}, `PRIME ${(st.prime_mode || '').toUpperCase()} · RUNTIME POWER ${(st.runtime_pm || 'unknown').toUpperCase()}`))),
      statusBox, profileBox,
      h('div', {class: 'section-h'}, h('span', {class: 'label bright'}, 'APPS'), h('span', {class: 'label'}, 'WHICH GPU DRAWS EACH APP')),
      h('p', {class: 'note'}, 'Choosing RTX moves the app\'s OpenGL/Vulkan rendering to the NVIDIA GPU (PRIME offload) the next time it opens. It does not turn on CUDA or NVENC: apps that support GPU compute choose it in their own settings (noted below). Your app files are not edited; FUSION_OS adds a marked launcher copy in ~/.local/share/applications and removes it when you go back to Default.'),
      appsBox);
    renderApps();
  }

  return {
    mount(el) {
      root = el; stop(); statusBox = null; apps = null;
      root.replaceChildren(dotLoader(260, 'READING GPUS').el);
      poll().then(loadApps);
      timer = setInterval(() => { if (!root.isConnected || !location.hash.startsWith('#gpu')) return stop(); poll(); }, 2000);
    },
  };
})();
