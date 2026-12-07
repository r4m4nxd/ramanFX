"""Seasonality: how a market has usually done in each calendar month (owner 2026-12-07, after market-bulls.com's
seasonal tendencies), from the monthly candles the scanners already hold. Pure.

    table(months)   months = [(date 'YYYY-MM-..', close), ...] oldest first, CLOSED months only
        -> 12 rows (January first), each [avg10, up10, n10, avg20, up20, n20]:
           avg = the average % change of that month, up = the years it closed higher, n = the years counted, over the
           last 10 and the last 20 years of data (fewer when the history is shorter; n = 0 -> avg 0).
A month's change = its close against the close of the month before it."""
from __future__ import annotations

from typing import List, Sequence, Tuple

WINDOWS = (10, 20)
MIN_YEARS = 5          # a reading over fewer years is not shown


def changes(months: Sequence[Tuple[str, float]]) -> List[Tuple[int, int, float]]:
    """[(year, month 1-12, % change)] for every month after the first; a gap in the history (a missing month) is skipped."""
    out = []
    for (d0, c0), (d1, c1) in zip(months, months[1:]):
        y0, m0, y1, m1 = int(d0[:4]), int(d0[5:7]), int(d1[:4]), int(d1[5:7])
        if (y1 * 12 + m1) - (y0 * 12 + m0) != 1 or not c0 or c0 <= 0 or c1 <= 0:
            continue
        out.append((y1, m1, (c1 / c0 - 1.0) * 100.0))
    return out


def table(months: Sequence[Tuple[str, float]]) -> List[List[float]]:
    ch = changes(months)
    rows = []
    for m in range(1, 13):
        mine = [(y, r) for y, mm, r in ch if mm == m]              # oldest first
        row: List[float] = []
        for w in WINDOWS:
            x = [r for _, r in mine[-w:]]
            row += [round(sum(x) / len(x), 2) if x else 0.0, sum(1 for r in x if r > 0), len(x)]
        rows.append(row)
    return rows


def of_series(S) -> List[List[float]]:
    """table() of a zones.Series of monthly bars (shift 1 = the newest closed month)."""
    return table([(S.T[j], S.C[j]) for j in range(S.n - 1, 0, -1)])


def reading(rows: Sequence[Sequence[float]], month: int):
    """The month's reading for a message: (avg %, years up, years counted) over the longest window with at least
    MIN_YEARS years (20 years first), or None."""
    if not rows or len(rows) < 12:
        return None
    r = rows[month - 1]
    for k in (3, 0):
        if len(r) > k + 2 and r[k + 2] >= MIN_YEARS:
            return r[k], int(r[k + 1]), int(r[k + 2])
    return None
