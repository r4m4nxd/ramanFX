"""The bigger picture behind a symbol (owner 2026-12-07): the weekly futures positioning (COT, tools/cot/cot.py ->
public/fx/cot.json) and the calendar month's usual direction (seasonality, stock_scanner/season.py ->
public/fx/season.json). Context for the owner's own checks: it never blocks or creates an alert.

    legs(sym)                 the futures markets behind a symbol: [(cot key, +1 same way / -1 inverted)]
    season_file(analyses)     public/fx/season.json from the scan's monthly rows
    lines(sym, d, ctx, now)   the 0-2 lines an alert card shows for a buy (d = +1) / sell (d = -1)
Pure except load() / write_season()."""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from typing import Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'stock_scanner'))
OUT_DIR = os.path.join(ROOT, 'public', 'fx')
MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

CCY = ('EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD', 'MXN', 'ZAR')
METAL = {'XAU': 'GOLD', 'XAG': 'SILVER', 'XPT': 'PLATINUM', 'XPD': 'PALLADIUM', 'XCU': 'COPPER'}
DIRECT = {'USDX': 'USD', 'DXY': 'USD', 'COPPER': 'COPPER', 'SPOTCRUDE': 'CRUDE', 'USOIL': 'CRUDE', 'SPOTBRENT': 'BRENT', 'UKOIL': 'BRENT',
          'NATGAS': 'NATGAS', 'HEATOIL': 'HEATOIL', 'US500': 'US500', 'NAS100': 'NAS100', 'US100': 'NAS100', 'US30': 'US30',
          'US2000': 'US2000', 'JPN225': 'JPN225', 'JP225': 'JPN225', 'BTCUSD': 'BTC', 'ETHUSD': 'ETH', 'CORN': 'CORN', 'WHEAT': 'WHEAT',
          'SOYBEANS': 'SOYBEANS', 'SOYBEAN': 'SOYBEANS', 'COFFEE': 'COFFEE', 'COCOA': 'COCOA', 'SUGAR': 'SUGAR', 'COTTON': 'COTTON'}
LABEL = {'USD': 'the US dollar', 'GOLD': 'gold', 'SILVER': 'silver', 'PLATINUM': 'platinum', 'PALLADIUM': 'palladium', 'COPPER': 'copper',
         'CRUDE': 'US oil', 'BRENT': 'Brent oil', 'NATGAS': 'natural gas', 'HEATOIL': 'heating oil', 'US500': 'the S&P 500',
         'NAS100': 'the Nasdaq 100', 'US30': 'the Dow', 'US2000': 'the Russell 2000', 'JPN225': 'the Nikkei', 'BTC': 'bitcoin', 'ETH': 'ether',
         'CORN': 'corn', 'WHEAT': 'wheat', 'SOYBEANS': 'soybeans', 'COFFEE': 'coffee', 'COCOA': 'cocoa', 'SUGAR': 'sugar', 'COTTON': 'cotton'}
CROWDED_HI, CROWDED_LO = 90, 10


def legs(sym: str) -> List[Tuple[str, int]]:
    s = (sym or '').upper().split('.', 1)[0]
    if s in DIRECT:
        return [(DIRECT[s], 1)]
    if len(s) != 6:
        return []
    a, b = s[:3], s[3:]
    out: List[Tuple[str, int]] = []
    if a in METAL:
        out.append((METAL[a], 1))
    elif a in CCY:
        out.append((a, 1))
    elif a != 'USD':
        return []
    if b in CCY:
        out.append((b, -1))
    elif b != 'USD':
        return out if a in METAL else []
    if not out and 'USD' in (a, b):
        return []
    return out


def season_file(analyses: Dict, now: Optional[dt.datetime] = None) -> Dict:
    import season as SE
    now = now or dt.datetime.now(dt.timezone.utc)
    syms = {}
    for sym, an in (analyses or {}).items():
        r = getattr(an, 'rows', {}).get('MN')
        if r is None or r.S.n < 62:                              # under 5 years of months: nothing worth showing
            continue
        try:
            syms[sym] = SE.of_series(r.S)
        except Exception:                                        # noqa: BLE001
            continue
    return {'generated': now.strftime('%Y-%m-%dT%H:%M:%SZ'), 'windows': list(SE.WINDOWS),
            'note': 'per symbol 12 rows (January first): [avg % 10y, years up, years, avg % 20y, years up, years]', 'symbols': syms}


def write_season(analyses: Dict, out_dir: str = OUT_DIR, log=print) -> None:
    try:
        js = season_file(analyses)
        if len(js['symbols']) < 5:
            return
        tmp = os.path.join(out_dir, 'season.json.tmp')
        with open(tmp, 'w') as f:
            json.dump(js, f, separators=(',', ':'))
        os.replace(tmp, os.path.join(out_dir, 'season.json'))
    except Exception as e:                                       # noqa: BLE001
        log(f'seasonality: skipped ({type(e).__name__}: {str(e)[:100]})')


def load(out_dir: str = OUT_DIR) -> Dict:
    ctx = {}
    for k in ('cot', 'season'):
        try:
            with open(os.path.join(out_dir, f'{k}.json')) as f:
                ctx[k] = json.load(f)
        except (OSError, ValueError):
            ctx[k] = {}
    return ctx


def _idx(g: Dict) -> Optional[int]:
    return g.get('i156') if g.get('i156') is not None else g.get('i26')


def cot_line(sym: str, d: int, cot: Dict) -> Optional[str]:
    """'Futures, 1 Dec: big funds net long the euro (82 of 100, adding) · with this buy'. Funds = the CFTC's large
    speculators; the number is where their net position sits in its own 3-year range."""
    mk = (cot or {}).get('markets') or {}
    parts, votes, date = [], [], ''
    for key, sign in legs(sym):
        m = mk.get(key)
        if not m or 'spec' not in m:
            continue
        g = m['spec']
        net, i = g.get('net', 0), _idx(g)
        date = max(date, str(m.get('date') or ''))
        name = LABEL.get(key, key)
        move = 'adding' if g.get('chg', 0) * (1 if net >= 0 else -1) > 0 else 'cutting'
        txt = f"net {'long' if net >= 0 else 'short'} {name}" + (f" ({i} of 100, {move})" if i is not None else f" ({move})")
        if i is not None and (i >= CROWDED_HI or i <= CROWDED_LO):      # the end of its own 3-year range (not 'long' / 'short')
            txt += ', near its 3-year ' + ('high' if i >= CROWDED_HI else 'low')
        parts.append(txt)
        votes.append((1 if net >= 0 else -1) * sign)
    if not parts:
        return None
    if all(v == d for v in votes):
        verdict = f"with this {'buy' if d > 0 else 'sell'}"
    elif all(v == -d for v in votes):
        verdict = f"against this {'buy' if d > 0 else 'sell'}"
    else:
        verdict = 'mixed'
    try:
        when = dt.date.fromisoformat(date).strftime('%-d %b')
    except ValueError:
        when = date
    return f"Futures, {when}: big funds {' and '.join(parts)} · {verdict}"


def season_line(sym: str, d: int, season: Dict, now: dt.datetime) -> Optional[str]:
    """'December in past years: up 14 of 20, average +1.3% · with this buy'."""
    import season as SE
    rows = ((season or {}).get('symbols') or {}).get(sym)
    r = SE.reading(rows, now.month) if rows else None
    if r is None:
        return None
    avg, up, n = r
    lean = 1 if up * 2 > n and avg > 0 else -1 if up * 2 < n and avg < 0 else 0
    verdict = 'no clear lean' if lean == 0 else f"{'with' if lean == d else 'against'} this {'buy' if d > 0 else 'sell'}"
    return f"{MONTHS[now.month - 1]} in past years: up {up} of {n}, average {avg:+.1f}% · {verdict}"


def lines(sym: str, d: int, ctx: Optional[Dict], now: Optional[dt.datetime] = None) -> List[str]:
    if not ctx:
        return []
    now = now or dt.datetime.now(dt.timezone.utc)
    out = []
    for fn, arg in ((cot_line, (sym, d, ctx.get('cot'))), (season_line, (sym, d, ctx.get('season'), now))):
        try:
            x = fn(*arg)
        except Exception:                                        # noqa: BLE001
            x = None
        if x:
            out.append(x)
    return out
