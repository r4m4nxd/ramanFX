"""Trend lines by the owner's LINE-CHART rule (2026-11-25; checked against his hand-drawn lines on gold H4 and gold /
AUD weekly). The same rule as the TradingView BotView 1.2 (public/tools/RamanFX_BotView.pine: bvZz, bvZzLine).

    swings      read off the CLOSES (the line chart): a zigzag, a swing counts once price has reversed by K x ATR(14)
    pivot       the wick extreme within 2 candles of the close swing (the line is drawn wick to wick)
    real peak   the fall that follows it CLOSES below the valley before it (a new low) before the next peak forms; real
                valley mirrored. (A spike top whose fall holds above the last valley is not a pivot: the lower peak
                after it, whose fall does break down, is.)
    line        see line(): pivot 1 = the last peak of the topping area (the top itself when it stands alone), pivot
                2 = the next lower real peak; KEPT until a candle closes beyond it.

Index convention as zones.Series: shift 0 = the phantom bar, 1 = the newest closed bar, larger = older. Pure.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence

K = 2.0
LOOKBACK = 300
WICK = 2
TOP_AREA = 2.5        # x ATR: swing peaks this close to the top's level belong to the topping area
BREAK_TOL = 0.1       # x ATR: a close beyond the line by less than this is a touch, not a break
MIN_RISE = 1.0        # x ATR between the two pivots
MIN_SLOPE = 0.015     # x ATR per bar
MAX_LEGS = 4          # the strong move away: up to this many candles in a row
STRONG_BODY = 0.6     # ... each with a body of at least this share of its range (big body, small wicks)
MIN_MOVE = 1.0        # ... and the whole move at least this many ATR
HISTORY = 3           # earlier moves whose (broken) line stays on the chart
KEEP = 360            # bars kept before a zone's move away when the line is read as of that moment


@dataclass
class Piv:
    bar: int
    p: float
    t: int            # +1 peak, -1 valley
    real: bool
    conf: int = -1    # shift of the close that made it real


@dataclass
class Line:
    dir: int          # +1 up line (under two valleys), -1 down line (over two peaks)
    a: int            # shift of the older pivot
    b: int            # shift of the newer pivot
    pa: float
    pb: float
    broken_at: int = -1
    mom: bool = False  # a momentum line (the top -> the first lower peak): only one lower peak exists yet

    def slope(self) -> float: return (self.pb - self.pa) / max(1, self.a - self.b)
    def at(self, j: float) -> float: return self.pb + self.slope() * (self.b - j)
    @property
    def live(self) -> bool: return self.broken_at < 0


def pivots(S, k: float = K, lookback: int = LOOKBACK) -> List[Piv]:
    """The line-chart swings, oldest first."""
    C = S.C
    bars = min(S.n - 3, lookback)
    if bars <= 20:
        return []
    zz = []
    hi = lo = bars
    d = 0
    for j in range(bars - 1, 0, -1):
        a = S.atr(j) or S.atr(1)
        if C[j] > C[hi]:
            hi = j
        if C[j] < C[lo]:
            lo = j
        if d >= 0 and C[hi] - C[j] >= k * a and hi > j:
            zz.append((hi, 1))
            d, lo, hi = -1, j, j
        elif d <= 0 and C[j] - C[lo] >= k * a and lo > j:
            zz.append((lo, -1))
            d, hi, lo = 1, j, j
    out: List[Piv] = []
    for i, (b, t) in enumerate(zz):
        # real: the swing that FOLLOWS it (up to the next swing of its own kind) closes beyond the swing before it
        real, conf = False, -1
        if i > 0:
            pv = zz[i - 1][0]
            end = zz[i + 2][0] if i + 2 < len(zz) else 0          # the next peak (valley): the following swing ends there
            for q in range(b - 1, end, -1):
                if (C[q] < C[pv]) if t > 0 else (C[q] > C[pv]):
                    real, conf = True, q
                    break
        wb = b
        for w in range(max(1, b - WICK), min(S.n - 1, b + WICK) + 1):
            if (S.H[w] > S.H[wb]) if t > 0 else (S.L[w] < S.L[wb]):
                wb = w
        out.append(Piv(wb, S.H[wb] if t > 0 else S.L[wb], t, real, conf))
    return out


def _past(S, t: 'Line', j: int) -> bool:
    """A candle that CLOSED beyond the line, by more than BREAK_TOL x ATR (a close a hair over the line is a touch)."""
    tol = BREAK_TOL * (S.atr(j) or S.atr(1))
    return (S.C[j] < t.at(j) - tol) if t.dir > 0 else (S.C[j] > t.at(j) + tol)


def _broken(S, t: 'Line') -> int:
    return next((j for j in range(t.b - 1, 0, -1) if _past(S, t, j)), -1)


def _clean(S, t: 'Line') -> bool:
    """No candle CLOSE beyond the line between its two pivots, and not near-level (such a line never breaks)."""
    ab = max(S.atr(t.b) or S.atr(1), 1e-12)
    if abs(t.pb - t.pa) < MIN_RISE * ab or abs(t.slope()) < MIN_SLOPE * ab:
        return False
    return not any(_past(S, t, j) for j in range(t.a - 1, t.b, -1))


def line(S, piv: Sequence[Piv], d: int, start: Optional[int] = None, end: int = 1) -> Optional[Line]:
    """The line of side d (-1 the down line over the peaks; +1 the up line, mirrored), as the owner draws it:
      1. the move starts at the last REAL valley (start; default) and its TOP is the highest wick since then.
      2. pivot 1 = the LAST swing peak of the topping area (within TOP_AREA x ATR of the top's level: a double top, a
         spike and its retest); the top itself when it stands alone (then the line is his 'momentum line': mom).
      3. pivot 2 = the next lower REAL peak; no candle close beyond the line between the two.
      4. the line is KEPT until a candle closes beyond it (later, smaller peaks do not move it); after a break the next
         lower real peak is tried from pivot 1 again.
    start / end: the shifts bounding the move (history: the move between two real valleys). Live, or the last broken
    one (broken_at), or None."""
    if start is None:
        start = next((p.bar for p in reversed(piv) if p.t == d and p.real), min(S.n - 1, LOOKBACK))
    if start - end < 3:
        return None
    X = S.H if d < 0 else S.L
    top = start - 1
    for j in range(start - 1, end - 1, -1):
        if (X[j] > X[top]) if d < 0 else (X[j] < X[top]):
            top = j
    beyond = lambda a, b: (a >= b) if d < 0 else (a <= b)          # noqa: E731  (a at / beyond b, away from the trend)
    area = TOP_AREA * (S.atr(top) or S.atr(1))
    edge = X[top] - area if d < 0 else X[top] + area
    live: Optional[Line] = None
    last: Optional[Line] = None
    p1 = Piv(top, X[top], -d, True)
    alone = True
    for p in piv:                                                  # oldest first
        if p.t != -d or p.bar > top or p.bar < end:
            continue
        if beyond(p.p, edge):                                      # still the topping area: its last peak is pivot 1
            if live is None and p.bar < p1.bar:
                p1, alone = p, False
            continue
        if live is not None:
            if live.broken_at > 0 and live.broken_at > p.bar:      # it broke before this peak formed
                last, live = live, None
            else:
                continue                                           # the line stands: this peak does not move it
        if not p.real:
            continue
        t = Line(d, p1.bar, p.bar, p1.p, p.p, mom=alone)
        if _clean(S, t):
            t.broken_at = _broken(S, t)
            live = t
    return live if live is not None else last


def history(S, piv: Sequence[Piv], d: int, moves: int = HISTORY) -> List[Line]:
    """The line of the current move and of the `moves` moves before it (each between two real valleys / peaks in a
    row), newest first: what a chart shows. The older ones are normally broken: dotted on the chart, the first sign of
    the reversal that followed."""
    marks = [p.bar for p in piv if p.t == d and p.real]            # oldest first
    out: List[Line] = []
    cur = line(S, piv, d)
    if cur is not None:
        out.append(cur)
    for k in range(1, moves + 1):
        if len(marks) <= k:
            break
        old = line(S, piv, d, marks[-k - 1], marks[-k])
        if old is not None and not any((old.a, old.b) == (x.a, x.b) for x in out):
            out.append(old)
    return out


def borrowed(S_hi, piv_hi: Sequence[Piv], S_lo, piv_lo: Sequence[Piv], d: int) -> Optional[Line]:
    """The line of side d on a bigger chart (weekly / monthly) read with the pivots of the chart below, inside the
    bigger chart's current move (the owner draws the same two pivots on both). In S_lo's shifts; None when none."""
    mark = next((p.bar for p in reversed(piv_hi) if p.t == d and p.real), None)
    if mark is None:
        return line(S_lo, piv_lo, d)
    t0 = S_hi.T[mark][:10]
    start = next((j for j in range(1, S_lo.n) if S_lo.T[j][:10] <= t0), S_lo.n - 1)
    return line(S_lo, piv_lo, d, start, 1)


def lines(S, k: float = K) -> Dict[int, Optional[Line]]:
    """{+1: the up line, -1: the down line} (each live, broken or None)."""
    piv = pivots(S, k)
    return {1: line(S, piv, 1), -1: line(S, piv, -1)}


def strong_legs(S, z) -> List[int]:
    """The strong move away of a zone (owner 2026-12-02): its departure candle and up to MAX_LEGS - 1 more candles in a
    row, all in the zone's direction with a big body and small wicks (body >= STRONG_BODY of the range). [] when the
    departure candle itself is not one, or the whole move is smaller than MIN_MOVE x ATR."""
    L, d = z.leg_bar, z.dir
    legs: List[int] = []
    j = L
    while j >= 1 and len(legs) < MAX_LEGS and S.cdir(j) == d and S.rng(j) > 0 and S.body(j) / S.rng(j) >= STRONG_BODY:
        legs.append(j)
        j -= 1
    if not legs:
        return []
    a = S.atr(L + 1) or S.atr(1)
    if a > 0 and abs(S.C[legs[-1]] - S.O[L]) < MIN_MOVE * a:
        return []
    return legs


def original(zones, z) -> bool:
    """Raja's ORIGINAL zone: formed by itself, with no older zone of its own side behind it (an older same-side zone of
    this timeframe, still standing when it formed, that it overlaps). Otherwise it formed with that zone's help: an
    inheritance zone."""
    for y in zones:
        if y is z or y.dir != z.dir or y.leg_bar <= z.leg_bar:
            continue
        if y.removed and y.removed_bar >= z.leg_bar:          # gone before this one formed
            continue
        if y.lo <= z.hi and y.hi >= z.lo:
            return False
    return True


def arrival(S, tf: str, zones, z) -> Optional[Dict]:
    """The owner's entry zone, for ONE zone: its STRONG move away (strong_legs: 1-4 big-bodied candles in a row) closed
    beyond the live trend line against it (the line-chart line, read on the candles before the move) AND removed at
    least one opposite zone. -> {'n': zones removed, 'known': the shift it became true, 'candles': candles of the move
    up to the close beyond the line, 'original': Raja's original zone (else inheritance)} or None."""
    import arrival as A
    L, d = z.leg_bar, z.dir
    legs = strong_legs(S, z)
    if not legs or S.n - 1 - L < 30:
        return None
    rem = [y for y in zones if y.dir == -d and y.removed and legs[-1] <= y.removed_bar <= L]
    if not rem:
        return None
    T = A.closed_series(S, L + 1, tf, KEEP)
    t = line(T, pivots(T), -d)
    if t is None or not t.live:
        return None
    cross = next((k for k in legs if ((S.C[k] > t.at(k - L)) if d > 0 else (S.C[k] < t.at(k - L)))), None)
    if cross is None:
        return None
    return {'n': len(rem), 'known': min(cross, max(y.removed_bar for y in rem), z.sa_bar), 'candles': L - cross + 1,
            'original': original(zones, z)}
