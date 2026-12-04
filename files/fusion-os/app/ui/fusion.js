/* FUSION_OS shared front-end: Python bridge, formatting, glyph components
   (ported from the boot-animation prototype: arc(), glyph rings, dot-matrix ring). */
const NS = 'http://www.w3.org/2000/svg';
const rad = d => d * Math.PI / 180;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eo = x => 1 - Math.pow(1 - x, 3);
const eio = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;

/* ---------------- bridge to Python ---------------- */
const fusion = (() => {
  let seq = 0;
  const pending = new Map(), listeners = {};
  window.__fusionReply = m => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.ok ? p.res(m.data) : p.rej(new Error(m.error));
  };
  window.__fusionEvent = (name, data) => (listeners[name] || []).forEach(f => f(data));
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fusion;
  function call(method, params = {}) {
    const id = 'c' + (++seq);
    const p = new Promise((res, rej) => pending.set(id, {res, rej}));
    p.id = id;
    if (!native)
      setTimeout(() => window.__fusionReply({id, ok: false, error: 'Not connected to the FUSION_OS backend — open it with fusion_os.py.'}));
    else
      native.postMessage(JSON.stringify({id, method, params}));
    return p;
  }
  return {
    call,
    on(name, fn) { (listeners[name] ||= []).push(fn); },
    cancel(task) { return call('fusion.cancel', {task: task.id || task}); },
    connected: !!native,
  };
})();

/* ---------------- formatting ---------------- */
function fmtBytes(b, digits) {
  if (!b || b < 1) return '0 B';
  const u = ['B', 'kB', 'MB', 'GB', 'TB'];
  let i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1000)));
  const v = b / Math.pow(1000, i);
  const d = digits ?? (v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2);
  return `${v.toFixed(d)} ${u[i]}`;
}
const tilde = p => p.replace(/^\/home\/[^/]+/, '~');
function ago(ts) {
  if (!ts) return 'never';
  const d = Math.floor((Date.now() / 1000 - ts) / 86400);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : d < 730 ? `${Math.round(d / 30)} months ago` : `${Math.round(d / 365)} years ago`;
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
function svgEl(tag, at, par) {
  const e = document.createElementNS(NS, tag);
  for (const k in at) e.setAttribute(k, at[k]);
  if (par) par.appendChild(e);
  return e;
}
/* prototype arc(): clockwise arc path centred on 0,0 */
function arc(r, a0, a1) {
  const x0 = r * Math.cos(rad(a0)), y0 = r * Math.sin(rad(a0)), x1 = r * Math.cos(rad(a1)), y1 = r * Math.sin(rad(a1));
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/* prototype glyph rings: dashed arcs that draw on, then rotate slowly */
function glyphRings(g, scale = 1) {
  const rings = [
    {r: 118, segs: [[10, 90], [130, 210], [250, 330]], w: 1.2, op: .75, dur: 60, dir: 1},
    {r: 140, segs: [0, 1, 2, 3, 4, 5].map(i => [i * 60 + 8, i * 60 + 38]), w: 1.2, op: .5, dur: 40, dir: -1},
    {r: 156, segs: [[20, 170], [200, 350]], w: .8, op: .35, dur: 90, dir: 1},
  ];
  rings.forEach((R, i) => {
    const rg = svgEl('g', {style: `transform-origin:0 0;animation:${R.dir > 0 ? 'spin' : 'spinr'} ${R.dur}s linear infinite`}, g);
    R.segs.forEach(s => {
      const p = svgEl('path', {d: arc(R.r * scale, s[0], s[1]), fill: 'none', stroke: '#fff', 'stroke-width': R.w,
        opacity: R.op, pathLength: 1, 'stroke-dasharray': 1, 'stroke-dashoffset': 1}, rg);
      p.animate([{strokeDashoffset: 1}, {strokeDashoffset: 0}], {duration: 1400, delay: 200 + i * 220, easing: 'cubic-bezier(.65,0,.35,1)', fill: 'forwards'});
    });
  });
  /* tick ring */
  const tg = svgEl('g', {}, g);
  for (let i = 0; i < 90; i++) {
    const a = rad(i * 4), L = i % 5 ? 5 : 9, r0 = 172 * scale;
    const t = svgEl('line', {x1: r0 * Math.cos(a), y1: r0 * Math.sin(a), x2: (r0 + L) * Math.cos(a), y2: (r0 + L) * Math.sin(a),
      stroke: '#fff', 'stroke-width': i % 5 ? .8 : 1.1, opacity: 0}, tg);
    t.animate([{opacity: 0}, {opacity: i % 5 ? .22 : .5}], {duration: 600, delay: 600 + i * 12, fill: 'forwards'});
  }
}

/* prototype loader: 96-dot ring with a bright head and fading trail */
function dotLoader(size = 260, label = 'SCANNING') {
  const svg = svgEl('svg', {viewBox: '-210 -210 420 420', width: size, height: size});
  const g = svgEl('g', {}, svg);
  glyphRings(g, .78);
  const N = 96, dots = [];
  for (let i = 0; i < N; i++) {
    const a = rad(i * 360 / N - 90);
    dots.push(svgEl('circle', {cx: 196 * Math.cos(a), cy: 196 * Math.sin(a), r: 2, fill: '#fff', opacity: .2}, g));
  }
  let raf, t0 = performance.now(), progress = null;
  function frame(now) {
    const t = (now - t0) / 1000;
    const head = progress == null ? (t / 1.6 % 1) * N : progress * N;
    dots.forEach((d, i) => {
      let k = head - i;
      if (progress == null && k < 0) k += N;
      let o = .2, r = 2;
      if (k > 0 && (progress != null || k < 24)) {
        const f = clamp(k / (progress == null ? 24 : 10));
        o = progress == null ? .95 - .75 * f : .95 - .5 * f;
        if (k < 2.5) r = 3 + (1 - k / 2.5) * .8;
      }
      d.setAttribute('opacity', o); d.setAttribute('r', r);
    });
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  const wrap = h('div', {class: 'loader'}, svg, h('div', {class: 'label loader-label'}, label));
  return {
    el: wrap,
    set(text) { wrap.querySelector('.loader-label').textContent = text; },
    progress(p) { progress = p == null ? null : clamp(p); },
    stop() { cancelAnimationFrame(raf); },
  };
}

/* ---------------- overlays ---------------- */
function modal({title, body, actions}) {
  const ov = h('div', {class: 'overlay'});
  const close = () => { ov.classList.remove('show'); setTimeout(() => ov.remove(), 350); };
  const m = h('div', {class: 'modal fadein'}, h('h2', {}, title), h('div', {class: 'body'}, body),
    h('div', {class: 'foot'}, ...(actions || []).map(a => h('button', {class: a.class || '', onclick: () => a.onclick(close)}, a.label))));
  ov.append(m);
  ov.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  document.body.append(ov);
  requestAnimationFrame(() => ov.classList.add('show'));
  return {close, el: m, overlay: ov};
}
function toast(text, ms = 3500) {
  const t = h('div', {class: 'toast'}, text);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, ms);
}
