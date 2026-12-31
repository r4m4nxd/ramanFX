"""ZoneMap alerts for the stock scan (owner 2026-12-31): the shared events and cards (zmalerts.py) on the watchlist
stocks, on the daily, weekly, monthly, 3-month, 6-month and 12-month charts only, once per daily scan; 'heading to'
measured in typical daily candles over the last 3 days. State: .cache/zonemap_alerts.json (the scan's cache). The
first run only seeds the state. Never raises into the scan.
"""
from __future__ import annotations

import os
from typing import Dict, List, Optional

import zmalerts as ZA
import zonemap as ZM
import zones as Z

TFS = ('D1', 'W1', 'MN', '3M', '6M', '12M')
RECENT = {'D1': 2, 'W1': 1, 'MN': 1, '3M': 1, '6M': 1, '12M': 1}
ATH_TFS = ('D1', 'W1', 'MN')
MIN_BARS = {'3M': 12, '6M': 10, '12M': 8}         # Alpaca history starts in 2016: ~43 quarters, ~21 halves, ~10 years


def _rows(bars) -> List[list]:
    return [[b.d, b.o, b.h, b.l, b.c] for b in bars]


def to_years(mn) -> List:
    """12M bars (calendar years) from closed monthly bars: a year counts once December closed; a first year
    without January (history starts mid-year) is dropped."""
    groups: Dict[str, List] = {}
    for b in mn:
        groups.setdefault(b.d[:4], []).append(b)
    out = []
    for n, (y, bs) in enumerate(sorted(groups.items())):
        ms = {int(b.d[5:7]) for b in bs}
        if 12 not in ms or (n == 0 and 1 not in ms):
            continue
        out.append(Z.Bar(bs[0].d, bs[0].o, max(b.h for b in bs), min(b.l for b in bs), bs[-1].c, sum(b.v for b in bs)))
    return out


def zonemap_of(d1, w1, mn) -> Dict[str, tuple]:
    """ZoneMap per timeframe from closed daily / weekly / monthly bars (3M / 6M / 12M built from the monthly)."""
    src = {'D1': d1, 'W1': w1, 'MN': mn, '3M': Z.to_quarters(mn, 3), '6M': Z.to_quarters(mn, 6), '12M': to_years(mn)}
    out = {}
    for tf in TFS:
        b = _rows(src[tf] or [])
        need = MIN_BARS.get(tf, 40)
        if len(b) >= need:
            out[tf] = (b, ZM.analyse(b, tf, min_bars=need))
    return out


def events(sym: str, d1, w1, mn, name: str = '') -> List[Dict]:
    """The recent ZoneMap events of one stock (new candles only) + 'heading to' (one typical daily candle away)."""
    try:
        zm = zonemap_of(d1, w1, mn)
        if 'D1' not in zm:
            return []
        px = d1[-1].c
        nd = 2 if px >= 1 else 4
        evs = ZA.events_of(sym, zm, nd, TFS, RECENT, ATH_TFS, market='stock')
        evs += ZA.approaching(sym, px, zm, nd, TFS, ATH_TFS, ZA.pace_of(zm['D1'][0], 1, 3), 'daily', '3 days', market='stock')
        for x in evs:
            x['name'] = name
        return evs
    except Exception:  # noqa: BLE001
        return []


def run(evs: List[Dict], prefs: Optional[Dict], send, cache_dir: str, notify: bool = True, write: bool = True, log=print) -> int:
    try:
        return ZA.run_alerts(ZA.ordered(evs, TFS), prefs, send, os.path.join(cache_dir, 'zonemap_alerts.json'),
                             'ZoneMap stock alerts', '', '', notify, write, log)
    except Exception as e:  # noqa: BLE001
        log(f'ZoneMap stock alerts: skipped ({type(e).__name__}: {str(e)[:120]})')
        return 0
