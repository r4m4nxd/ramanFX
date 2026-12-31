"""RamanFX ZoneMap engine: the zones and trend lines of the TradingView indicator RamanFX ZoneMap 3.27, in Python.

Bars: a list of [label, open, high, low, close] (oldest first, closed candles only). `analyse(bars, tf)` returns
zones, trend lines and all-time high / low lines. Standard library only.

ZONES (supply / demand)
  base     the candle before the move (small-bodied ones before it join, at most 3); in a non-stop move the big
           candles in the move's direction are part of the move, the base is the candle before them
  edges    far edge = the base's extreme wick (a wick longer than one average candle is left out unless it is the
           all-time high / low); near edge = the base's extreme body; at least half an average candle tall
  picked   price stays away from the near edge 3 candles, the move candle + the next 2 reach 1.75 zone heights,
           the move is 2+ average candles long, AND the move removed something: an opposite zone (one that had kept
           price away 4 candles), a trend line, or it made an all-time high / low
  merged   same side, formed within 3 candles: the newest is kept; an older standing zone that overlaps 20%+ of a
           new one keeps its place (the new one is not drawn)
  broken   the first wick past the far edge
TREND LINES (Kevin's recipe, owner's real pivots)
  real swings (zigzag): a pullback of 40% of the recent leg, legs of 2+ average candles (1.5 weekly and up),
  pivots of a kind 10+ candles apart. Down line: real peak -> valley -> lower high (pivot 2, the real wick; it only
  re-angles when a candle CLOSES past it before the lower low) -> drawn at the lower low; it cuts no candle (else
  pivot 1 slides to the next highest point); broken by the first candle fully past it. A pause inside a one-candle
  move is never a pivot 1. Up lines mirrored.
ALL-TIME HIGH / LOW LINES
  the all-time high (low) once price pulled back 2 average candles from it, 5+ candles before the candle that
  breaks it; flat, from the extreme to that candle.
"""
from __future__ import annotations

from typing import Dict, List, Optional

# ---- settings (ZoneMap 3.27 defaults) ----
STAY, MOVE, LEG, MIN_H = 3, 1.75, 2.0, 0.5
OPP_STAY = 4
WALK_BIG, WALK_LOC, WALK_CONT = 1.5, 1.0, 2.5
ZZ_R, ZZ_W, ZZ_SP = 0.4, 100, 10
L_RMIN, L_RMAX, L_DROP, L_GAP, L_SMIN, L_GMAX, L_N = 0.40, 0.90, 0.75, 10, 0.04, 500, 2
ATH_GAP, ATH_PB = 5, 2.0
HIGH_TFS = ('W1', 'MN', '1W', '1M', '3M', '6M', '12M')
MONTHLY_TFS = ('MN', '1M', '3M', '6M', '12M')


def _tr(b):
    return [b[0][2] - b[0][3]] + [max(b[i][2], b[i - 1][4]) - min(b[i][3], b[i - 1][4]) for i in range(1, len(b))]


def _atr14(b):
    tr = _tr(b)
    out, s = [], 0.0
    for i in range(len(b)):
        s += tr[i]
        if i >= 14:
            s -= tr[i - 14]
        out.append(s / min(14, i + 1))
    return out


def atr100(b):
    tr = _tr(b)
    c = [0.0]
    for x in tr:
        c.append(c[-1] + x)
    return [(c[i + 1] - c[max(0, i - 99)]) / (i + 1 - max(0, i - 99)) for i in range(len(b))]


# =========================== zone candidates (Pine cand + extEdges) ===========================
def candidates(b):
    n = len(b)
    O = [x[1] for x in b]; H = [x[2] for x in b]; L = [x[3] for x in b]; C = [x[4] for x in b]
    atr = _atr14(b)
    bas = lambda i: (H[i] - L[i] <= 0) or abs(C[i] - O[i]) <= 0.5 * (H[i] - L[i])
    cd = lambda i: 1 if C[i] > O[i] else -1 if C[i] < O[i] else 0
    pre_hi, pre_lo, mh, ml = [], [], -1e300, 1e300
    for i in range(n):
        mh = max(mh, H[i]); ml = min(ml, L[i]); pre_hi.append(mh); pre_lo.append(ml)
    out = []
    for o in range(2, n):
        d = cd(o); o0 = o
        p = o - 1
        expl = H[o] - L[o] >= 1.5 * (H[p] - L[p]) and (C[o] > H[p] if d == 1 else C[o] < L[p])
        if d == 0 or (bas(o) and not expl):
            continue
        beyond = C[o] > H[p] if d == 1 else C[o] < L[p]

        def big(q, d=d, o=o, o0=o0):
            if not (cd(q) == d and not bas(q)):
                return False
            if (H[q] - L[q]) >= WALK_BIG * (atr[o - 1] or 1):
                return True
            if q >= 3 and abs(C[q] - O[q]) >= WALK_LOC * sum(H[x] - L[x] for x in range(q - 3, q)) / 3:
                return True
            return q >= 1 and (H[o0] - L[o0]) >= WALK_CONT * (atr[o0 - 1] or 1) and (C[q] > H[q - 1] if d == 1 else C[q] < L[q - 1])
        if big(p):
            q = p
            while q > 1 and big(q) and o - q < 6:
                q -= 1
            if big(q):
                continue
            o = q + 1; p = q
            if any(c['mv'] == o and c['dir'] == d for c in out[-8:]):
                continue
            beyond = True
        strong = cd(p) == -d or abs(C[o] - O[o]) >= 1.5 * abs(C[p] - O[p]) or H[o] - L[o] >= 1.5 * (H[p] - L[p])
        if not (beyond and (strong or o != o0)):
            continue
        bh, bl = H[p], L[p]; aa = atr[o - 1] or (H[o] - L[o]); tol = 0.1 * (atr[o] or (H[o] - L[o]))
        j = p - 1; cnt = 1
        while cnt < 4 and j >= 0 and bas(j) and H[j] <= bh + tol and L[j] >= bl - tol:
            j -= 1; cnt += 1
        b0 = j + 1
        bodyHi = max(O[p], C[p]); bodyLo = min(O[p], C[p]); wHi = wLo = None
        for k in range(b0, p + 1):
            bt = max(O[k], C[k]); bb = min(O[k], C[k]); bodyHi = max(bodyHi, bt); bodyLo = min(bodyLo, bb)
            h10 = max(H[max(0, k - 10):k + 1]); l10 = min(L[max(0, k - 10):k + 1])
            hk = H[k] if (H[k] - bt <= 0.75 * aa or H[k] >= h10) else bt
            lk = L[k] if (bb - L[k] <= 0.75 * aa or L[k] <= l10) else bb
            wHi = hk if wHi is None else max(wHi, hk); wLo = lk if wLo is None else min(wLo, lk)
        if d == 1:
            dist = min(wLo, L[o]); prox = bodyHi
            if prox - dist < MIN_H * aa:
                prox = max(bh, H[p])
        else:
            dist = max(wHi, H[o]); prox = bodyLo
            if dist - prox < MIN_H * aa:
                prox = min(bl, L[p])
        if (prox - dist) * d <= 0:
            continue
        # the base as drawn
        sb = lambda k: (H[k] - L[k] <= 0) or abs(C[k] - O[k]) <= 0.55 * (H[k] - L[k])
        aa = atr[o - 1] or (H[o] - L[o]); tol = 0.03 * aa; q = o - 1
        ath = (lambda k: L[k] <= pre_lo[k]) if d == 1 else (lambda k: H[k] >= pre_hi[k])
        if d == 1:
            wk = lambda k: L[k] if (min(O[k], C[k]) - L[k] <= 1.0 * aa or ath(k)) else min(O[k], C[k])
        else:
            wk = lambda k: H[k] if (H[k] - max(O[k], C[k]) <= 1.0 * aa or ath(k)) else max(O[k], C[k])
        xd = min(wk(q), wk(o)) if d == 1 else max(wk(q), wk(o)); xp = max(O[q], C[q]) if d == 1 else min(O[q], C[q]); m = 1; j = q - 1
        if sb(q):
            while m < 3 and j >= 0 and sb(j):
                bt = max(O[j], C[j]); bb = min(O[j], C[j])
                if bt > H[j + 1] + tol or bb < L[j + 1] - tol:
                    break
                xd = min(xd, wk(j)) if d == 1 else max(xd, wk(j)); xp = max(xp, bt) if d == 1 else min(xp, bb); m += 1; j -= 1
        if abs(xp - xd) < MIN_H * aa:
            xp = xd + d * MIN_H * aa
        out.append(dict(mv=o, dir=d, dist=dist, prox=prox, xd=xd, xp=xp, b0=b0, xb0=j + 1, nb=cnt))
    return out


# =========================== real swings (zigzag) ===========================
def zigzag(b, A, minleg=2.0):
    piv = []
    d = 0; ei = 0; ep = None; si = 0; sp = None
    hi = lambda k: b[k][2]; lo = lambda k: b[k][3]
    for k in range(1, len(b)):
        if d == 0:
            if hi(k) - lo(0) >= minleg * A[k]:
                d = 1; si, sp = 0, lo(0); ei, ep = k, hi(k); piv.append((0, lo(0), -1)); continue
            if hi(0) - lo(k) >= minleg * A[k]:
                d = -1; si, sp = 0, hi(0); ei, ep = k, lo(k); piv.append((0, hi(0), 1)); continue
            continue
        if d == 1:
            if hi(k) > ep:
                ei, ep = k, hi(k); lw = min(lo(m) for m in range(max(0, ei - ZZ_W), ei + 1))
            leg = ep - (sp if ei - si <= ZZ_W else lw)
            lastP = next((p[0] for p in reversed(piv) if p[2] == 1), -10**9)
            if leg >= minleg * A[ei] and ep - lo(k) >= ZZ_R * leg and ei - lastP >= ZZ_SP:
                piv.append((ei, ep, 1)); d = -1; si, sp = ei, ep; ei, ep = k, lo(k)
            elif leg >= minleg * A[ei] and ep - lo(k) >= ZZ_R * leg and len(piv) >= 2 and piv[-2][2] == 1 and ep > piv[-2][1]:
                piv.pop(); piv.pop(); piv.append((ei, ep, 1)); d = -1; si, sp = ei, ep; ei, ep = k, lo(k)
            elif lo(k) < sp and len(piv) >= 2:
                piv.pop(); d = -1; si, sp = piv[-1][0], piv[-1][1]; ei, ep = k, lo(k)
        else:
            if lo(k) < ep:
                ei, ep = k, lo(k); hw = max(hi(m) for m in range(max(0, ei - ZZ_W), ei + 1))
            leg = (sp if ei - si <= ZZ_W else hw) - ep
            lastV = next((p[0] for p in reversed(piv) if p[2] == -1), -10**9)
            if leg >= minleg * A[ei] and hi(k) - ep >= ZZ_R * leg and ei - lastV >= ZZ_SP:
                piv.append((ei, ep, -1)); d = 1; si, sp = ei, ep; ei, ep = k, hi(k)
            elif leg >= minleg * A[ei] and hi(k) - ep >= ZZ_R * leg and len(piv) >= 2 and piv[-2][2] == -1 and ep < piv[-2][1]:
                piv.pop(); piv.pop(); piv.append((ei, ep, -1)); d = 1; si, sp = ei, ep; ei, ep = k, hi(k)
            elif hi(k) > sp and len(piv) >= 2:
                piv.pop(); d = 1; si, sp = piv[-1][0], piv[-1][1]; ei, ep = k, hi(k)
    return piv


# =========================== trend lines ===========================
def _fractals(b, n=L_N):
    pk = []; vl = []
    for c in range(n, len(b) - n):
        if all(b[c][2] > b[k][2] for k in range(c - n, c)) and all(b[c][2] >= b[k][2] for k in range(c + 1, c + n + 1)):
            pk.append(c)
        if all(b[c][3] < b[k][3] for k in range(c - n, c)) and all(b[c][3] <= b[k][3] for k in range(c + 1, c + n + 1)):
            vl.append(c)
    return pk, vl


def _pause(b, sg, q, zzs):
    """A pivot 1 that is only a pause inside a one-candle move (it stays inside that candle's body)."""
    a0 = max([k for k in zzs if k < q - 1], default=None)
    if a0 is None or q - a0 > 300:
        return False
    if sg == -1:
        a1 = max(range(a0, q), key=lambda k: b[k][2]); mv = b[a1][2] - b[a0][3]
        k = max(range(a0 + 1, a1 + 1), key=lambda m: b[m][4] - b[m][1], default=None)
        return k is not None and b[k][4] - b[k][1] >= 0.5 * mv > 0 and b[q][3] >= b[k][1]
    a1 = min(range(a0, q), key=lambda k: b[k][3]); mv = b[a0][2] - b[a1][3]
    k = max(range(a0 + 1, a1 + 1), key=lambda m: b[m][1] - b[m][4], default=None)
    return k is not None and b[k][1] - b[k][4] >= 0.5 * mv > 0 and b[q][2] <= b[k][1]


def line_candidates(b, tf=''):
    """Each trend line as it is drawn at its lower low (higher high): ai/ap = pivot 1, bj/bp = pivot 2, start = the
    candle that confirmed it, sg 1 = down line over the highs, -1 = up line under the lows."""
    mon = tf in MONTHLY_TFS
    leg2 = 2.5 if mon else 3.0; smax = 0.35 if mon else 0.25
    AT = atr100(b)
    pk, vl = _fractals(b); out = []
    zzp = zigzag(b, atr100(b), 1.5 if tf in HIGH_TFS else 2.0)
    for sg, piv, opp in ((1, pk, vl), (-1, vl, pk)):
        H = (lambda k: b[k][2]) if sg == 1 else (lambda k: -b[k][3])
        Lo = (lambda k: b[k][3]) if sg == 1 else (lambda k: -b[k][2])
        Cl = (lambda k: b[k][4]) if sg == 1 else (lambda k: -b[k][4])
        zzs = {z[0] for z in zzp if z[2] == sg}
        zzo = {z[0] for z in zzp if z[2] == -sg}
        for v in opp:
            vlv = Lo(v); j = None; p2 = None; best = None
            for k in range(v + 1, min(len(b), v + 600)):
                if Lo(k) < vlv:
                    j = k; break
                if best is None or H(k) > best:
                    best, p2 = H(k), k
            if j is None or p2 is None or p2 - v < 1:
                continue
            run = -1e18; chosen = None; cands = []
            for q in reversed([q for q in piv if q < v]):
                if H(q) <= run:
                    continue
                run = H(q)
                p2s = {L['p2'] for L in out if L['sg'] == sg}
                if not any(abs(q - k) <= 1 for k in zzs):
                    if q not in p2s or not any(abs(v - k) <= 1 for k in zzo):
                        continue
                    if _pause(b, sg, q, zzs):
                        continue
                if v - q > 300:
                    break
                leg = H(q) - vlv
                if leg <= 0 or H(p2) >= H(q):
                    continue
                r = (H(p2) - vlv) / leg
                if r < L_RMIN:
                    break
                if r > L_RMAX:
                    continue
                if leg < leg2 * AT[p2] or H(q) - H(p2) < L_DROP * AT[p2]:
                    continue
                if min(Lo(k) for k in range(q, p2 + 1)) < vlv:
                    continue
                t2 = p2; fixed = False
                t2 = max(range(v + 1, j), key=lambda k: (H(k) - H(q)) / (k - q))
                s2 = (H(p2) - H(q)) / (p2 - q)
                if not any(H(k) > H(q) + s2 * (k - q) + 1e-9 for k in range(p2 + 1, j)):
                    t2 = p2
                if not any(Cl(k) > H(q) + s2 * (k - q) + 1e-9 for k in range(p2 + 1, j + 1)):
                    t2 = p2; fixed = True
                if H(q) - H(t2) < L_DROP * AT[p2]:
                    continue
                sl = (H(t2) - H(q)) / (t2 - q)
                if any(H(k) > H(q) + sl * (k - q) + 1e-9 for k in range(q + 1, t2)):
                    # the swing point itself makes the line cut candles: start from the next highest clean point
                    q0 = q; q = None
                    for k1 in sorted(range(q0 + 1, v), key=lambda k: -H(k)):
                        t2 = max(range(v + 1, j), key=lambda k: (H(k) - H(k1)) / (k - k1))
                        s2 = (H(p2) - H(k1)) / (p2 - k1)
                        if not any(H(k) > H(k1) + s2 * (k - k1) + 1e-9 for k in range(p2 + 1, j)):
                            t2 = p2
                        if not any(Cl(k) > H(k1) + s2 * (k - k1) + 1e-9 for k in range(p2 + 1, j + 1)):
                            t2 = p2; fixed = True
                        s1 = (H(t2) - H(k1)) / (t2 - k1)
                        if not any(H(k) > H(k1) + s1 * (k - k1) + 1e-9 for k in range(k1 + 1, t2)):
                            q = k1; sl = s1; break
                    if q is None:
                        q = q0; continue
                    if H(q) - H(t2) < L_DROP * AT[p2]:
                        q = q0; continue
                bj = t2; bad = False
                for k in range(t2 + 1, j + 1):
                    if Cl(k) > H(q) + sl * (k - q):
                        bad = True; break
                    if H(k) > H(q) + sl * (k - q) and not fixed:
                        sl = (H(k) - H(q)) / (k - q); bj = k
                if bad or sl >= 0:
                    continue
                if t2 - q < L_GAP or t2 - q > L_GMAX or abs(sl) > smax * AT[p2] or abs(sl) < L_SMIN * AT[p2]:
                    continue
                if _pause(b, sg, q, zzs):
                    continue
                chosen = (q, sl, bj, t2); cands.append(chosen)
                break
            if cands:
                p2s = {L['p2'] for L in out if L['sg'] == sg}
                ch = [c for c in cands if c[0] in p2s]
                if ch:
                    chosen = ch[0]
            if chosen:
                q, sl, bj, t2 = chosen
                ap = b[q][2] if sg == 1 else b[q][3]
                out.append(dict(p2=t2, sg=sg, ai=q, ap=ap, bj=bj, bp=ap + (sl if sg == 1 else -sl) * (bj - q), start=j, v1=v))
    return sorted(out, key=lambda L: L['start'])


def run_lines(b, R):
    """Lines through time: a line is broken by the first candle fully past it; a new line of the same direction
    stops the running one (at the old line's pivot 2 when the new line starts there, else where they cross)."""
    segs = []; act = []; ri = 0
    for t in range(len(b)):
        x = b[t]
        for L in list(act):
            sg = L['sg']; v = L['ap'] + L['sl'] * (t - L['ai'])
            if (x[3] - v > 0) if sg == 1 else (v - x[2] > 0):
                L['end'] = t; L['brk'] = True; segs.append(L); act.remove(L)
        while ri < len(R) and R[ri]['start'] <= t:
            p = dict(R[ri]); ri += 1; sg = p['sg']; p['sl'] = (p['bp'] - p['ap']) / (p['bj'] - p['ai']); p['end'] = None; p['brk'] = False
            if any(L['ai'] == p['ai'] and L['bj'] == p['bj'] for L in act):
                continue
            if any(L['sg'] == sg and p['ai'] < L['ai'] < p['bj'] for L in segs + act):
                continue
            if any(L['sg'] == sg and L['ai'] == p['ai'] for L in segs + act):
                continue
            for L in list(act):
                if L['sg'] != sg:
                    continue
                e = t
                if L.get('p2') == p['ai'] or abs(L.get('bj', -9) - p['ai']) <= 1:
                    e = max(p['ai'], L['ai'] + 1)
                elif L['sl'] != p['sl']:
                    xc = (p['ap'] - L['ap'] + L['sl'] * L['ai'] - p['sl'] * p['ai']) / (L['sl'] - p['sl'])
                    if max(L['ai'], p['ai']) < xc < t:
                        e = max(int(xc), L['ai'] + 1)
                L['end'] = e; segs.append(L); act.remove(L)
            for L in segs:
                if L['sg'] == sg and (L.get('p2') == p['ai'] or abs(L.get('bj', -9) - p['ai']) <= 1) and L['end'] is not None and L['end'] > p['ai']:
                    L['end'] = max(p['ai'], L['ai'] + 1)
            act.append(p)
    return segs, act


# =========================== zones: pick ===========================
def pick_zones(b, segs, act):
    n = len(b); Z = candidates(b)
    tr = _tr(b)
    A = [sum(tr[max(0, i - 13):i + 1]) / min(14, i + 1) for i in range(n)]
    for z in Z:
        d = z['dir']
        z['brk'] = next((m for m in range(z['mv'] + 1, n) if (b[m][3] < z['xd'] if d == 1 else b[m][2] > z['xd'])), None)
    pre_hi, pre_lo, mh, ml = [], [], -1e300, 1e300
    for i in range(n):
        mh = max(mh, b[i][2]); ml = min(ml, b[i][3]); pre_hi.append(mh); pre_lo.append(ml)
    for z in Z:
        i = z['mv']; d = z['dir']; px = z['xp']; lo, hi = min(z['xd'], px), max(z['xd'], px); hz = hi - lo
        ext = b[i][2] if d == 1 else b[i][3]; e = min(n - 1, i + 10)
        for m in range(i, min(n, i + 11)):
            ext = max(ext, b[m][2]) if d == 1 else min(ext, b[m][3]); mv = abs(ext - px); back = (ext - b[m][3]) if d == 1 else (b[m][2] - ext)
            if m > i + 2 and mv > 0 and back >= 0.4 * mv:
                e = m; break
        e3 = max(b[m][2] for m in range(i, min(n, i + 3))) if d == 1 else min(b[m][3] for m in range(i, min(n, i + 3)))
        z['mvr'] = (e3 - px) * d / hz if hz > 0 else 0
        z['stay'] = next((m - i for m in range(i + 1, min(n, i + 11)) if (b[m][3] <= px if d == 1 else b[m][2] >= px)), 10)
        z['leg'] = abs(ext - px) / A[i - 1] if A[i - 1] > 0 else 0.0    # flat candles (no range): no move
        z['e'] = e
    # opposite zones removed in the move window: those that had kept price away OPP_STAY candles
    out = []
    for z in sorted(Z, key=lambda z: z['mv']):
        i = z['mv']; d = z['dir']; e = z['e']; zb = z['brk'] if z['brk'] is not None else n
        z['opp'] = sum(1 for y in Z if y['stay'] >= OPP_STAY + 1 and y['dir'] == -d and y['brk'] is not None and y['mv'] < i and i <= y['brk'] <= e)

        def touch(L, z=z, i=i, d=d):
            if z['xb0'] < L['ai']:
                return False
            for q in range(z['xb0'], i):
                v = L['ap'] + L['sl'] * (q - L['ai'])
                if d == 1 and b[q][2] > v + 0.1 * A[q]:
                    return False
                if d == -1 and b[q][3] < v - 0.1 * A[q]:
                    return False
            return True
        z['line'] = sum(1 for L in segs if L.get('brk') and L['sg'] == d and i <= L['end'] <= min(i + 20, zb) and touch(L))
        z['ath'] = (max(x[2] for x in b[i:e + 1]) > pre_hi[i - 1]) if d == 1 else (min(x[3] for x in b[i:e + 1]) < pre_lo[i - 1])
        ok = z['stay'] >= STAY and z['mvr'] >= MOVE and z['leg'] >= LEG
        if ok and (z['opp'] or z['line'] or z['ath']):
            out.append(z)
    lh = lambda z: (min(z['xd'], z['xp']), max(z['xd'], z['xp']))
    keep = []
    for z in sorted(out, key=lambda z: -z['mv']):
        lo, hi = lh(z); hide = False
        for k in keep:
            if k['dir'] != z['dir']:
                continue
            klo, khi = lh(k); dm = k['mv'] - z['mv']; ov = min(hi, khi) - max(lo, klo)
            if (dm <= 3 and -ov <= max(khi - klo, A[k['mv'] - 1])) or (dm <= 6 and ov > 0):
                hide = True
        if not hide:
            keep.append(z)
    fin = []
    for z in sorted(keep, key=lambda z: z['mv']):
        lo, hi = lh(z)
        if any(k['dir'] == z['dir'] and (k['brk'] is None or k['brk'] > z['mv']) and z['mv'] - k['mv'] > 6 and min(hi, lh(k)[1]) - max(lo, lh(k)[0]) >= 0.2 * (hi - lo) for k in fin):
            continue
        fin.append(z)
    return fin


# =========================== all-time high / low lines ===========================
def ath_lines(b, start=0):
    A = _atr14(b); H = [x[2] for x in b]; L = [x[3] for x in b]; out = []
    if start >= len(b):
        return out, None
    run = {}
    for k in (1, -1):
        ei = start; ep = H[start] if k == 1 else L[start]; ext = L[start] if k == 1 else H[start]
        for i in range(start + 1, len(b)):
            v = H[i] if k == 1 else L[i]
            if (v > ep if k == 1 else v < ep):
                if i - ei >= ATH_GAP and (ep - ext if k == 1 else ext - ep) >= ATH_PB * A[ei]:
                    out.append(dict(k=k, a=ei, b=i, p=ep))
                ei = i; ep = v; ext = L[i] if k == 1 else H[i]
            else:
                ext = min(ext, L[i]) if k == 1 else max(ext, H[i])
        if len(b) - 1 - ei >= ATH_GAP and (ep - ext if k == 1 else ext - ep) >= ATH_PB * A[ei]:
            run[k] = dict(k=k, a=ei, b=None, p=ep)
    return sorted(out, key=lambda x: x['b']), run


# =========================== everything ===========================
def analyse(b: List, tf: str = '', ath_start: int = 0, min_bars: int = 30) -> Dict:
    """zones: dir (1 demand / -1 supply), far / near (prices), base (first base candle), move (move candle),
    broken (candle index or None), tested (first candle back at the near edge, or None), opp_n (opposite zones its
    move removed), base_n (basing candles), move_x (the move away in zone heights), stay (candles price stayed
    away, 10 = 10+), why (opp / line / ath). lines: sg (1 down / -1 up), a, pa (pivot 1), b, pb
    (pivot 2), slope (per candle), start (candle that confirmed it), end (None = running), broken (True = a candle
    fully past it; False with an end = stopped by a newer line). ath: flat lines k (1 high / -1 low), a, b, p;
    ath_run: the current all-time high / low (no break yet)."""
    if len(b) < max(min_bars, 5):
        return {'zones': [], 'lines': [], 'ath': [], 'ath_run': {}}
    R = line_candidates(b, tf)
    segs, act = run_lines(b, R)
    Z = pick_zones(b, segs, act)
    zones = []
    for z in Z:
        d, near, end = z['dir'], z['xp'], (z['brk'] if z['brk'] is not None else len(b))
        tested = next((k for k in range(z['mv'] + 1, end) if (b[k][3] <= near if d == 1 else b[k][2] >= near)), None)
        zones.append({'dir': d, 'far': z['xd'], 'near': near, 'base': z['xb0'], 'move': z['mv'], 'broken': z['brk'],
                      'tested': tested, 'opp_n': z['opp'], 'base_n': z['mv'] - z['xb0'], 'move_x': round(z['mvr'], 2),
                      'stay': z['stay'],
                      'why': [w for w, f in (('opp', z['opp']), ('line', z['line']), ('ath', z['ath'])) if f]})
    lines = [{'sg': L['sg'], 'a': L['ai'], 'pa': L['ap'], 'b': L['bj'], 'pb': L['bp'], 'slope': L['sl'], 'start': L['start'],
              'end': L['end'], 'broken': bool(L['brk'])} for L in sorted(segs + act, key=lambda L: L['ai'])]
    ath, run = ath_lines(b, ath_start)
    return {'zones': zones, 'lines': lines, 'ath': ath, 'ath_run': run}


def line_at(L: Dict, i: int) -> float:
    """The line's price on candle i."""
    return L['pa'] + L['slope'] * (i - L['a'])
