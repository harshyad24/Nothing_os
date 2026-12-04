#!/usr/bin/env python3
"""Synthesise the Ubuntu Mac startup chime (original sound, no samples).
A warm D-major-add9 chord struck once: soft attack, bell overtones that fade
quickly, a long glowing tail, slight detune and stereo spread. ~3.2 s, 48 kHz."""
import math, random, struct, sys, wave

RATE, LEN = 48000, 3.2
OUT = sys.argv[1] if len(sys.argv) > 1 else 'startup.wav'
NOTES = [(146.83, 0.9, -0.5), (220.00, 0.7, 0.4), (293.66, 0.8, -0.2),   # D3 A3 D4
         (369.99, 0.6, 0.3), (440.00, 0.5, -0.35), (659.25, 0.32, 0.5)]  # F#4 A4 E5
N = int(RATE * LEN)
L = [0.0] * N
R = [0.0] * N
random.seed(7)
for f, amp, pan in NOTES:
    gl, gr = math.cos((pan + 1) * math.pi / 4), math.sin((pan + 1) * math.pi / 4)
    # partials: (ratio, level, decay seconds) — fundamental glows, overtones ring briefly like a bell
    partials = [(1.0, 1.0, 1.9), (2.0, 0.35, 0.9), (3.0, 0.12, 0.45), (4.01, 0.06, 0.25)]
    for detune in (-0.0006, 0.0006):
        ph = random.random() * 2 * math.pi
        for ratio, lvl, dec in partials:
            w = 2 * math.pi * f * ratio * (1 + detune) / RATE
            a = amp * lvl * 0.5
            k = math.exp(-1 / (dec * RATE))
            env = 1.0
            for i in range(N):
                att = min(1.0, i / (0.035 * RATE))          # 35 ms soft attack
                s = a * env * att * math.sin(w * i + ph)
                L[i] += s * gl
                R[i] += s * gr
                env *= k
# gentle fade-out over the last 0.6 s and a touch of room (short stereo echoes)
for d, g in ((int(0.031 * RATE), 0.18), (int(0.047 * RATE), 0.14)):
    for i in range(N - 1, d - 1, -1):
        L[i] += R[i - d] * g
        R[i] += L[i - d] * g
fade = int(0.6 * RATE)
for i in range(N - fade, N):
    t = (N - i) / fade
    L[i] *= t * t; R[i] *= t * t
peak = max(max(abs(x) for x in L), max(abs(x) for x in R))
gain = 10 ** (-6 / 20) / peak                                  # peak at -6 dBFS
with wave.open(OUT, 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
    w.writeframes(b''.join(struct.pack('<hh', int(L[i] * gain * 32767), int(R[i] * gain * 32767)) for i in range(N)))
print(OUT, f'{LEN}s')
