#!/usr/bin/env python3
"""Render the FUSION_OS Plymouth theme assets.

Geometry, colours and timing are taken from the approved prototype
(reference/FUSION_OS — Boot Animation.html, viewBox 1600x900, centre 800,400).
Plymouth's script plugin can only move, fade, scale and rotate bitmaps, so the
SVG stroke-dash reveals are baked into short PNG frame sequences here.

Assets are drawn for 1920x1080 (K = 1.2 px per prototype unit) and scaled once
at boot by the script when the screen differs.
"""
import json
import math
import os
import sys

import subprocess

import cairo

K = 1.2                       # px per prototype unit at 1080p
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), 'fusion-os')
LOGO_SVG = '/usr/share/icons/Yaru/scalable/places/distributor-logo-symbolic.svg'
FONT = 'Ubuntu'

os.makedirs(OUT, exist_ok=True)
for f in os.listdir(OUT):
    if f.endswith('.png'):
        os.remove(os.path.join(OUT, f))

# official logo + typography come from the GJS helper (librsvg / Pango)
env = {k: v for k, v in os.environ.items() if k != 'LD_LIBRARY_PATH'}
subprocess.run(['gjs', '-m', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'render_vector.js'), OUT, str(K)],
               check=True, env=env)
LOGO_HI = cairo.ImageSurface.create_from_png(os.path.join(OUT, '_logo-hi.png'))   # 64 px / SVG unit
TEXT = json.load(open(os.path.join(OUT, '_text.json')))


def greyscale_text(name, rgb):
    """Fontconfig may give subpixel (coloured) anti-aliasing; collapse it to grey coverage."""
    from PIL import Image
    path = os.path.join(OUT, name)
    im = Image.open(path).convert('RGBA')
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            cov = (r + g + b) / 3 * a / 255 / max(rgb)       # coverage 0..1
            px[x, y] = (*rgb, max(0, min(255, round(cov * 255))))
    im.save(path)


for f in os.listdir(OUT):
    if f.startswith('char-'):
        greyscale_text(f, (255, 255, 255))
    elif f.startswith('status-'):
        greyscale_text(f, (0x8a, 0x8a, 0x8a))

clamp = lambda x, a=0.0, b=1.0: min(b, max(a, x))
P = lambda t, a, b: clamp((t - a) / (b - a))
eo = lambda x: 1 - (1 - x) ** 3
eio = lambda x: 4 * x ** 3 if x < .5 else 1 - (-2 * x + 2) ** 3 / 2
meta = {'K': K}


def canvas(size):
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    return s, cairo.Context(s)


def save(surf, name):
    surf.write_to_png(os.path.join(OUT, name))


# ------------------------------------------------------------------ logo ----
# Official Ubuntu "Circle of Friends" (Yaru distributor logo), recoloured white.
nodes = [(3.5898, 6.2344 + 1.6758), (10.551, 2.5645 + 1.6758), (10.176, 10.551 + 1.6738)]


def circumcentre(a, b, c):
    ax, ay = a; bx, by = b; cx, cy = c
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    return ux, uy


ccx, ccy = circumcentre(*nodes)
orbit = math.dist((ccx, ccy), nodes[0])
node_angles = [math.degrees(math.atan2(y - ccy, x - ccx)) for x, y in nodes]
meta['node_angles'] = node_angles

# prototype: node orbit 44 * 1.7 (scale) = 74.8 units
LOGO_ORBIT = 74.8
unit = LOGO_ORBIT * K / orbit          # px per SVG unit
LOGO_SIZE = int(math.ceil(2 * (orbit + 1.675 + 0.6) * unit)) + 8


def draw_logo(cr, size, scale=1.0):
    cr.save()
    cr.translate(size / 2, size / 2)
    k = unit * scale / 64.0
    cr.scale(k, k)
    cr.translate(-ccx * 64, -ccy * 64)
    cr.set_source_surface(LOGO_HI, 0, 0)
    cr.get_source().set_filter(cairo.FILTER_BEST)
    cr.paint()
    cr.restore()


# Reveal: angular wipe following the arcs (the prototype draws the arcs on),
# nodes pop in one after another, then the mark settles from 0.94 to 1.0 scale.
LOGO_FRAMES = 36
for i in range(LOGO_FRAMES):
    p = i / (LOGO_FRAMES - 1)
    s, cr = canvas(LOGO_SIZE)
    wipe = eio(P(p, 0.0, 0.85))
    scale = 0.94 + 0.06 * eo(p)
    # draw the full mark into a temp surface, then mask it with a soft conic wipe
    tmp, tcr = canvas(LOGO_SIZE)
    draw_logo(tcr, LOGO_SIZE, scale)
    mask, mcr = canvas(LOGO_SIZE)
    mcr.translate(LOGO_SIZE / 2, LOGO_SIZE / 2)
    start = math.radians(node_angles[0])
    sweep = 2 * math.pi * wipe
    steps = 120
    for k in range(steps):
        a0 = start + sweep * k / steps
        a1 = start + sweep * (k + 1) / steps + 0.01
        edge = clamp((sweep - (sweep * k / steps)) / 0.6)   # soft leading edge
        mcr.move_to(0, 0)
        mcr.arc(0, 0, LOGO_SIZE, a0, a1)
        mcr.close_path()
        mcr.set_source_rgba(1, 1, 1, edge if wipe < 1 else 1)
        mcr.fill()
    if wipe >= 1:
        mcr.paint()
    cr.set_source_surface(tmp, 0, 0)
    cr.mask_surface(mask, 0, 0)
    # nodes pop (prototype: scale 0 -> 1, staggered)
    for n, (nx, ny) in enumerate(nodes):
        ps = eo(P(p, 0.25 + n * 0.17, 0.62 + n * 0.17))
        if 0 < ps < 1:
            cr.save()
            cr.translate(LOGO_SIZE / 2, LOGO_SIZE / 2)
            x = (nx - ccx) * unit * scale
            y = (ny - ccy) * unit * scale
            cr.arc(x, y, 1.675 * unit * scale * ps, 0, 2 * math.pi)
            cr.set_source_rgba(1, 1, 1, 1)
            cr.fill()
            cr.restore()
    save(s, f'logo-{i:02d}.png')
meta['logo_frames'] = LOGO_FRAMES


# ------------------------------------------------------------------ rings ---
def ring_image(name, r, segs, w, p, size=None, cap=cairo.LINE_CAP_BUTT):
    size = size or int(math.ceil(2 * (r + w + 2) * K))
    s, cr = canvas(size)
    cr.translate(size / 2, size / 2)
    cr.set_line_width(w * K)
    cr.set_line_cap(cap)
    cr.set_source_rgba(1, 1, 1, 1)
    for a0, a1 in segs:
        if p <= 0:
            continue
        end = a0 + (a1 - a0) * p
        cr.new_sub_path()
        cr.arc(0, 0, r * K, math.radians(a0), math.radians(end))
        cr.stroke()
    save(s, name)
    return size


RINGS = [
    dict(name='ring1', r=118, segs=[[10, 90], [130, 210], [250, 330]], w=1.2, op=.75, sp=6, dir=1),
    dict(name='ring2', r=140, segs=[[i * 60 + 8, i * 60 + 38] for i in range(6)], w=1.2, op=.5, sp=9, dir=-1),
    dict(name='ring3', r=156, segs=[[20, 170], [200, 350]], w=.8, op=.35, sp=4, dir=1),
    # node markers: short thick ticks aimed at the real logo nodes, static
    dict(name='ring4', r=128, segs=[[a - 5, a + 5] for a in node_angles], w=3.5, op=.9, sp=0, dir=0),
]
RING_FRAMES = 16
for R in RINGS:
    for i in range(RING_FRAMES):
        ring_image(f"{R['name']}-{i:02d}.png", R['r'], R['segs'], R['w'], eio(i / (RING_FRAMES - 1)))
meta['rings'] = [{k: R[k] for k in ('name', 'op', 'sp', 'dir')} for R in RINGS]
meta['ring_frames'] = RING_FRAMES

# sweep arc (rotated at runtime)
ring_image('sweep.png', 118, [[0, 26]], 2.4, 1.0, cap=cairo.LINE_CAP_ROUND)

# notches pointing at the nodes
size = int(math.ceil(2 * 114 * K))
s, cr = canvas(size)
cr.translate(size / 2, size / 2)
cr.set_line_width(1.2 * K)
cr.set_source_rgba(1, 1, 1, 1)
for a in node_angles:
    ra = math.radians(a)
    cr.move_to(100 * K * math.cos(ra), 100 * K * math.sin(ra))
    cr.line_to(110 * K * math.cos(ra), 110 * K * math.sin(ra))
    cr.stroke()
save(s, 'notch.png')

# tick ring: 90 ticks, staggered clockwise fade-in baked into frames
TICK_FRAMES = 16
size = int(math.ceil(2 * 184 * K))
for f in range(TICK_FRAMES):
    p = f / (TICK_FRAMES - 1)
    s, cr = canvas(size)
    cr.translate(size / 2, size / 2)
    for i in range(90):
        a = math.radians(i * 4)
        L = 9 if i % 5 == 0 else 5
        o = (0.5 if i % 5 == 0 else 0.22) * eo(P(p, i / 90 * 0.65, i / 90 * 0.65 + 0.35))
        if o <= 0:
            continue
        cr.set_line_width((1.1 if i % 5 == 0 else .8) * K)
        cr.set_source_rgba(1, 1, 1, o)
        cr.move_to(172 * K * math.cos(a), 172 * K * math.sin(a))
        cr.line_to((172 + L) * K * math.cos(a), (172 + L) * K * math.sin(a))
        cr.stroke()
    save(s, f'ticks-{f:02d}.png')
meta['tick_frames'] = TICK_FRAMES

# loading dots (prototype: 96 dots on r=196, head grows to r≈3.8)
for name, r in (('dot', 2.0), ('dot-mid', 3.0), ('dot-head', 3.8)):
    d = int(math.ceil(2 * r * K)) + 2
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, d, d)
    cr = cairo.Context(s)
    cr.arc(d / 2, d / 2, r * K, 0, 2 * math.pi)
    cr.set_source_rgba(1, 1, 1, 1)
    cr.fill()
    save(s, f'{name}.png')


# ------------------------------------------------------------------ text -----
meta['brand'] = TEXT['brand']
meta['status'] = TEXT['status']

# cursor: 2 x 34 units
cw, chh = max(2, round(2 * K)), round(34 * K)
s = cairo.ImageSurface(cairo.FORMAT_ARGB32, cw, chh)
cr = cairo.Context(s)
cr.set_source_rgba(1, 1, 1, 1)
cr.paint()
save(s, 'cursor.png')

json.dump(meta, open(os.path.join(OUT, 'assets.json'), 'w'), indent=1)
for tmp in ('_logo-hi.png', '_text.json'):
    os.remove(os.path.join(OUT, tmp))
print('assets ->', OUT, '| logo orbit px', round(LOGO_ORBIT * K, 1), '| node angles', [round(a, 1) for a in node_angles])

# ------------------------------------------------------- script + descriptor --
THEME_DIR = '/usr/share/plymouth/themes/fusion-os'
hdr = ['/* generated by gen_assets.py — asset constants */',
       f'K = {K};',
       f'LOGO_FRAMES = {LOGO_FRAMES};',
       f'RING_FRAMES = {RING_FRAMES};',
       f'TICK_FRAMES = {TICK_FRAMES};',
       f'NRINGS = {len(RINGS)};']
for i, R in enumerate(RINGS):
    hdr.append(f'ring_name[{i}] = "{R["name"]}"; ring_op[{i}] = {R["op"]}; ring_sp[{i}] = {R["sp"]}; ring_dir[{i}] = {R["dir"]};')
b = meta['brand']
hdr.append(f'NCHARS = {len(b["chars"])};')
for i, c in enumerate(b['chars']):
    hdr.append(f'char_x[{i}] = {c["x"]:.2f}; char_w[{i}] = {c["w"]:.2f};')
hdr += [f'BRAND_W = {b["width"]};', f'BRAND_BASE = {b["baseline"]};', f'BRAND_Y = {b["y"]};',
        f'STATUS_BASE = {meta["status"]["initialising"]["baseline"]};', '']
body = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'script_body.script')).read()
open(os.path.join(OUT, 'fusion-os.script'), 'w').write('\n'.join(hdr) + '\n' + body)
open(os.path.join(OUT, 'fusion-os.plymouth'), 'w').write(f"""[Plymouth Theme]
Name=FUSION_OS
Description=FUSION_OS cinematic boot: official Ubuntu logo, Glyph rings, dot-matrix loader
ModuleName=script

[script]
ImageDir={THEME_DIR}
ScriptFile={THEME_DIR}/fusion-os.script
""")
print('script + descriptor written')
