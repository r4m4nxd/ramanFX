"""The owner's supply / demand zones (2026-12-02), learned from the zones he drew on his AUDUSD and EURUSD sheets and
checked against them (tests/test_ownerzones.py: 10 of his zones, to about a pip). The older detector (zones.detect: a
base of small-bodied candles only, broken by a close) drew thin strips where he boxes the whole pause.

    pause   the candle right before the move away, plus the candles before it that belong to the same pause:
            small-bodied ones (not oversized: <= BASE_BIG ATR), and big-bodied ones only when they are small (<= SMALL
            ATR), overlap the bodies already in the pause, and are not the second of two in a row the same way (that is
            a move). Each clearly smaller than the move away (x RATIO); at most MAX_BASE candles.
    move    1-4 candles in a row the same way that are not pause candles; its strength is their combined range.
    edges   the near edge on the pause's BODIES, the far edge on the WICKS (the pause + the first move candle). At a
            turn (the candle before the pause moved INTO the zone) the far edge is that candle's wick when it is the
            extreme. The zone may be at most MAX_H ATR tall.
    known   as soon as the move away has closed (no extra candle; the next candle may already test it).
    broken  by the first WICK through the far edge (the box ends there); tested = price came back to the near edge.

Returns zones.Zone objects (oldest first), so the arrival / line code reads them like the older detector's. Pure.
"""
from __future__ import annotations

from typing import List

import zones as Z

MAX_BASE = 6
RATIO = 1.2
MAX_H = 1.5
BASE_BIG = 1.3
SMALL = 1.0
MAX_LEGS = 4
LOOKBACK = 200


def detect(S, lookback: int = LOOKBACK) -> List[Z.Zone]:
    def atrv(j):
        return S.atr(j) or S.atr(1)

    def pause(j):
        return S.rng(j) > 0 and S.basing(j) and S.rng(j) <= BASE_BIG * atrv(j)
    out: List[Z.Zone] = []
    for L in range(min(lookback, S.n - MAX_BASE - 3), 0, -1):
        d = S.cdir(L)
        if d == 0 or S.rng(L) <= 0 or pause(L):
            continue
        if L + 1 < S.n and S.cdir(L + 1) == d and not pause(L + 1):
            continue                                            # not the first candle of the move
        last = L
        while last - 1 >= 1 and L - (last - 1) < MAX_LEGS and S.cdir(last - 1) == d and not pause(last - 1):
            last -= 1
        atr = atrv(L)
        best = None
        for end in range(L, last - 1, -1):                      # the shortest move that is clearly bigger than the pause
            lr = max(S.H[x] for x in range(end, L + 1)) - min(S.L[x] for x in range(end, L + 1))
            k, prox, dist = 0, 0.0, 0.0
            while k < MAX_BASE and L + 1 + k < S.n:
                b = L + 1 + k
                if S.rng(b) * RATIO > lr:
                    break
                if k > 0 and not pause(b):
                    if S.basing(b) or S.rng(b) > SMALL * atr:
                        break                                   # an oversized candle: a move
                    if not S.basing(b - 1) and S.cdir(b - 1) == S.cdir(b):
                        break                                   # two in a row the same way: a move
                    blo = min(min(S.O[x], S.C[x]) for x in range(L + 1, b))
                    bhi = max(max(S.O[x], S.C[x]) for x in range(L + 1, b))
                    if max(S.O[b], S.C[b]) < blo or min(S.O[b], S.C[b]) > bhi:
                        break                                   # its body is outside the pause's bodies
                bs = range(L + 1, b + 1)
                if d > 0:
                    px = max(max(S.O[x], S.C[x]) for x in bs)
                    ds = min(min(S.L[x] for x in bs), S.L[L])
                else:
                    px = min(min(S.O[x], S.C[x]) for x in bs)
                    ds = max(max(S.H[x] for x in bs), S.H[L])
                if abs(px - ds) > MAX_H * atr:
                    break
                prox, dist, k = px, ds, k + 1
            if k > 0:
                best = (end, k, prox, dist, lr)
                break
        if best is None:
            continue
        end, k, prox, dist, lr = best
        t = L + k + 1                                           # the candle before the pause: at a turn its wick is the extreme
        if t < S.n and S.cdir(t) == -d:
            ext = S.L[t] if d > 0 else S.H[t]
            if ((ext < dist) if d > 0 else (ext > dist)) and abs(prox - ext) <= MAX_H * atr:
                dist = ext
        sa = end - 1                                            # the zone exists once the move away has closed; a next candle
                                                                # that dips back into it is a first test, not a reason to drop it
        z = Z.Zone(tf=S.tf, dir=d, prox=prox, dist=dist, leg_bar=L, base_n=k, sa_bar=max(sa, 1),
                   leg_ratio=lr / (max(S.rng(x) for x in range(L + 1, L + k + 1)) or lr or 1.0),   # flat candles: no division by zero
                   cont=(S.cdir(L + 1 + k) == d) if L + 1 + k < S.n else False, gap=0.0, leg2=end < L,
                   base_start=S.T[L + k], made=S.T[max(sa, 1)])
        for j in range(sa, 0, -1):
            if (S.L[j] < dist) if d > 0 else (S.H[j] > dist):   # a WICK through the far edge breaks the zone
                z.removed, z.removed_bar = True, j
                break
            if not z.tested and ((S.L[j] <= prox) if d > 0 else (S.H[j] >= prox)):
                z.tested, z.tested_bar = True, j
        out.append(z)
    return out


def strong(zones, z, within: int = 8) -> bool:
    """The zone's move away removed at least one opposite zone (within `within` candles of leaving it)."""
    return any(y.dir == -z.dir and y.removed and z.leg_bar - within <= y.removed_bar <= z.leg_bar for y in zones)
