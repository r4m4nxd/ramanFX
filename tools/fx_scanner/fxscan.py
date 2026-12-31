"""Automated FX zone scanner (Raja rules, top-down MN -> W1 -> D1 -> H4 -> H1, 3M context), Pepperstone symbols, OANDA data.

    python tools/fx_scanner/fxscan.py                    # scan if a new H1 candle closed, write public/fx, Telegram
    python tools/fx_scanner/fxscan.py --force            # scan even without a new H1 candle
    python tools/fx_scanner/fxscan.py --check            # seconds: is there an unscanned complete H1 candle?
    python tools/fx_scanner/fxscan.py --only EURUSD,XAUAUD --no-notify
    python tools/fx_scanner/fxscan.py --selftest         # synthetic data end to end, prints the Telegram text
    python tools/fx_scanner/fxscan.py --preview-telegram # alert / H4 digest / daily summary of public/fx/latest.json

Outputs (contract: tools/fx_scanner/SCHEMA.md): public/fx/latest.json and public/fx/d/<class>.json (per-instrument
detail with bars for the charts). Dedupe state for Telegram: <cache>/state.json (actions/cache); the schedule state
(last scanned H1 / H4, last daily summary, last H4 digest) is also committed as public/fx/state.json.

Hourly: every new H1 candle is a full scan; Telegram then gets ONLY the instant alert when something is new. The H4
digest goes out once per new H4 candle, the daily summary once per new D1 candle (as before H1 was added).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
STOCK = os.path.join(os.path.dirname(HERE), 'stock_scanner')
for _p in (HERE, STOCK, os.path.join(HERE, 'fixtures')):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import data as SD  # noqa: E402
import fxcfg as C  # noqa: E402
import fxarrival as FA  # noqa: E402  (Raja arrival / realignment alerts)
import fxcore as F  # noqa: E402
import fxnotify as N  # noqa: E402
import kevin as K  # noqa: E402
import oanda as O  # noqa: E402
import prefs as P  # noqa: E402  (stock_scanner/prefs.py: the owner's bot preferences)
import guests as G  # noqa: E402  (stock_scanner/guests.py: the market messages to the bot's guests)
import sources as SRC  # noqa: E402  (extra data sources: synthetic crosses, crypto, Yahoo)
import sources.ctrader_feed as CTF  # noqa: E402  (Pepperstone bars, cTrader Open API)
import watchlist as W  # noqa: E402
import zones as Z  # noqa: E402
from zones import Bar  # noqa: E402

DISCLAIMER = ('Rule-based scan, not financial advice. Levels come from the OANDA feed; Pepperstone quotes can differ by '
              'a few pips: check on your Pepperstone chart (ZoneVision MT5) before placing.')
CHART_BARS = {'H1': 80, 'H4': 80, 'D1': 80, 'W1': 52, 'MN': 60}   # MN: the bot's 4-quarter chart (not built from W1)
USDX_PARTS = {'EUR_USD': -0.576, 'USD_JPY': 0.136, 'GBP_USD': -0.119, 'USD_CAD': 0.091, 'USD_SEK': 0.042, 'USD_CHF': 0.036}
USDX_K = 50.14348112
USDX_META = {'name': 'USDX', 'type': 'INDEX', 'displayName': 'US Dollar Index (synthetic)', 'pipLocation': -2, 'displayPrecision': 3}


def now_utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


# ---- universe --------------------------------------------------------------------------------------------------------
def universe(instruments: List[Dict], wl: Dict, include_cfd: Optional[bool] = None, extra: Optional[List[Dict]] = None) -> List[Dict]:
    """CURRENCY + METAL (+ CFD with FX_INCLUDE_CFD) + every watchlist instrument (CFDs included), each with sym
    (Pepperstone name), cls, group (watchlist section) and wl. `extra` = the extra-source instruments
    (sources.meta of instruments.json `extra`): only watchlist ones are scanned; an account instrument wins."""
    by = {**{i['name']: i for i in (extra or [])}, **{i['name']: i for i in instruments}}
    pick = {i['name']: i for i in C.select(instruments, include_cfd)}
    for n in wl['names']:
        if n == 'USDX':
            pick[n] = {**USDX_META, 'cls': 'cfd'}
        elif n in by and n not in pick:
            i = by[n]
            pick[n] = {**i, 'cls': i.get('cls') or C.fx_class(n, i.get('type') or 'CFD')}
        elif n not in by and n not in pick and not by:
            pick[n] = {'name': n, 'type': 'CFD', 'cls': C.fx_class(n, 'CFD')}
    if CTF.enabled():
        for sym in ct_fx_extra():                           # Pepperstone forex outside the watchlist (cTrader only)
            n = f'{sym[:3]}_{sym[3:]}'
            if n not in pick:
                q = sym[3:]
                loc = 0 if q in ('KRW', 'CLP', 'COP', 'IDR') else (-2 if q in ('JPY', 'HUF', 'INR', 'TWD') else -4)
                pick[n] = {'name': n, 'type': 'CURRENCY', 'displayName': f'{sym[:3]}/{q}', 'pipLocation': loc,
                           'displayPrecision': {0: 2, -2: 3}.get(loc, 5), 'source': 'ctrader', 'cls': C.fx_class(n, 'CURRENCY')}
    sym_of = {it['instrument']: W.tv_ticker(it['symbol']) for it in wl['items'] if it['instrument']}
    out = []
    for n, i in pick.items():
        sym = sym_of.get(n) or W.pepper_symbol(n)
        out.append({**i, 'sym': sym, 'tv': f'PEPPERSTONE:{sym}', 'group': wl['sections'].get(n, '') or ('FX EXOTICS (Pepperstone)' if i.get('source') == 'ctrader' else ''), 'wl': n in wl['sections']})
    if CTF.enabled() and any(o['wl'] for o in out):
        # 2026-11 (owner): with Pepperstone's own feed the universe is exactly his TradingView watchlist; the OANDA-only
        # pairs outside it (AUDHKD, XAUCAD ...) are not Pepperstone symbols
        out = [o for o in out if o['wl'] or o.get('source') == 'ctrader']
    order = {n: k for k, n in enumerate(wl['names'])}
    return sorted(out, key=lambda i: (not i['wl'], order.get(i['name'], 0), C.CLASSES.index(i['cls']), i['sym']))


def synth_usdx(parts: Dict[str, Dict[str, List[Bar]]]) -> Dict[str, List[Bar]]:
    """ICE dollar index from OANDA pairs: 50.14348112 x EURUSD^-0.576 x USDJPY^0.136 x GBPUSD^-0.119 x USDCAD^0.091
    x USDSEK^0.042 x USDCHF^0.036, per bar label present in every part. Open / close exact; high / low the bound of
    the parts' extremes (each part's high or low, by the sign of its weight). D1 / W1 / MN bars that the H4 history
    covers from their start take the high / low of their synthetic H4 bars instead (a much tighter bound: the parts'
    extremes rarely fall in the same 4 hours). Still an approximation: USDX is context only (fxcfg.CONTEXT_ONLY)."""
    out: Dict[str, List[Bar]] = {}
    for tf in ('H1', 'H4', 'D1', 'W1', 'MN'):
        maps = {n: {b.d: b for b in parts[n].get(tf, [])} for n in USDX_PARTS}
        common = sorted(set.intersection(*(set(m) for m in maps.values()))) if maps else []
        bars = []
        for lbl in common:
            def val(pick):
                v = USDX_K
                for n, w in USDX_PARTS.items():
                    v *= getattr(maps[n][lbl], pick(w)) ** w
                return v
            o, c = val(lambda w: 'o'), val(lambda w: 'c')
            h, l = val(lambda w: 'h' if w > 0 else 'l'), val(lambda w: 'l' if w > 0 else 'h')
            bars.append(Bar(lbl, o, max(h, o, c), min(l, o, c), c))
        out[tf] = bars
    h4 = out.get('H4') or []
    if h4:
        first = h4[0].d
        for tf in ('D1', 'W1', 'MN'):
            groups: Dict = {}
            for b in h4:
                groups.setdefault(C.period_key(tf, b.d), []).append(b)
            fixed = []
            for b in out[tf]:
                g = groups.get(C.period_key(tf, b.d))
                if g and b.d >= first:
                    hh, ll = max(x.h for x in g), min(x.l for x in g)
                    b = Bar(b.d, b.o, max(hh, b.o, b.c), min(ll, b.o, b.c), b.c)
                fixed.append(b)
            out[tf] = fixed
    return out


# ---- the scan --------------------------------------------------------------------------------------------------------
BarsGetter = Callable[[Dict], Tuple[Dict[str, List[Bar]], Optional[float]]]


def run(uni: List[Dict], get_bars: BarsGetter, workers: int = 4, log=print) -> Dict:
    """Fetch + analyse every instrument. Returns {'analyses': {sym: FxAnalysis}, 'signals', 'watch', 'hits', 'errors',
    'uni'}."""
    bars: Dict[str, Dict[str, List[Bar]]] = {}
    spread: Dict[str, Optional[float]] = {}
    errors: Dict[str, str] = {}
    lock = threading.Lock()

    def one(i):
        if i['name'] == 'USDX':
            if CTF.enabled():                               # Pepperstone's own USDX first; the synthetic one below if not
                try:
                    b = CTF.bars('USDX')
                    if len(b.get('H4') or []) >= 50:
                        with lock:
                            bars['USDX'], spread['USDX'] = b, None
                        i['ct'] = True
                except Exception:  # noqa: BLE001
                    pass
            return
        try:
            b, sp = get_bars(i)
            with lock:
                bars[i['name']], spread[i['name']] = b, sp
        except Exception as e:  # noqa: BLE001
            with lock:
                errors[i['sym']] = f'{type(e).__name__}: {str(e)[:120]}'
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        list(ex.map(one, uni))
    if any(i['name'] == 'USDX' for i in uni) and 'USDX' not in bars:
        missing = [n for n in USDX_PARTS if n not in bars]
        for n in missing:                                   # parts outside the universe: fetch them too
            try:
                bars[n], _ = get_bars({'name': n, 'type': 'CURRENCY', 'sym': n.replace('_', '')})
            except Exception as e:  # noqa: BLE001
                errors['USDX'] = f'part {n}: {type(e).__name__}'
        if 'USDX' not in bars and all(n in bars for n in USDX_PARTS):
            bars['USDX'], spread['USDX'] = synth_usdx(bars), None
    analyses, sigs, watch, hits = {}, [], [], {}
    for i in uni:
        b = bars.get(i['name'])
        if not b or len(b.get('H4') or []) < 60:
            if i['sym'] not in errors and i['name'] in bars:
                errors[i['sym']] = 'too little H4 history'
            continue
        try:
            an = F.analyse(i, b, spread.get(i['name']))
            ss = F.signals(an)
            hh = F.zone_hits(an)
        except Exception as e:  # noqa: BLE001
            errors[i['sym']] = f'analysis: {type(e).__name__}: {e}'
            continue
        analyses[i['sym']] = an
        meta = inst_fields(an.inst)
        for s in ss:
            s.update(meta)
            s['ctx3'] = F.six(an.rows['3M'], an.price, an.nd)
            (sigs if s['kind'] in ('BUY', 'SELL') else watch).append(s)
        hits[i['sym']] = [{**h, **meta, 'px': round(an.price, an.nd)} for h in hh]
    sigs.sort(key=lambda s: (not s['wl'], -s['score'], abs(s['to_entry_pips'])))
    watch.sort(key=lambda s: (not s['wl'], -s['score']))
    return {'analyses': analyses, 'signals': sigs, 'watch': watch, 'hits': hits, 'errors': errors, 'uni': uni}


def inst_fields(i: Dict) -> Dict:
    out = {'sym': i['sym'], 'oanda': i['name'], 'cls': i['cls'], 'group': i.get('group') or '', 'wl': bool(i.get('wl')),
           'tv': i.get('tv') or f"PEPPERSTONE:{i['sym']}", 'digits': C.digits_of(i), 'pip': C.pip_of(i),
           'exotic': i['cls'] == 'exotic'}
    if i.get('source') not in (None, 'oanda') and not i.get('ct'):   # extra sources only (a cTrader-fed symbol is Pepperstone's own: no note)
        out['src'] = i['source']
        out['feed'] = i.get('feed') or i['source']
        if i.get('unofficial'):
            out['unofficial'] = True
        if i.get('approximate'):
            out['approx'] = True
        if i.get('pip_mode'):
            out['pip_mode'] = i['pip_mode']
    return out


def pack(bars: List[Bar], n: int, nd: int) -> List[list]:
    return [[b.d, round(b.o, nd), round(b.h, nd), round(b.l, nd), round(b.c, nd)] for b in bars[-n:]]


MT5_TFS = ('H1', 'H4', 'D1', 'W1', 'MN')
MT5_LOWER = {'MN': 'W1', 'W1': 'D1', 'D1': 'H4', 'H4': 'H1'}
MT5_PER_SIDE = 4


ZONE_RULE = os.environ.get('FX_ZONE_RULE', 'zonemap')    # 'zonemap' (ZoneMap 3.27) | 'owner' (the 2026-12 owner rule)
ZM_BROKEN_LINES = 2       # broken ZoneMap trend lines kept per timeframe and direction (newest)


def zm_bars(S) -> List[list]:
    """The closed candles of a zones.Series, oldest first, as ZoneMap reads them: [label, o, h, l, c]."""
    return [[S.T[i], S.O[i], S.H[i], S.L[i], S.C[i]] for i in range(S.n - 1, 0, -1)]


def zm_analysis(an: F.FxAnalysis) -> Dict[str, Tuple[List[list], Dict]]:
    """ZoneMap zones / lines / all-time high-low lines per timeframe (computed once per instrument and scan)."""
    got = getattr(an, '_zm', None)
    if got is not None:
        return got
    import zonemap as ZM
    got = {}
    for tf in MT5_TFS:
        r = an.rows.get(tf)
        if r is None or not r.ok or r.S.n < 40:
            continue
        b = zm_bars(r.S)
        got[tf] = (b, ZM.analyse(b, tf))
    an._zm = got
    return got


def zonemap_view(an: F.FxAnalysis) -> Dict:
    """mt5_view with the ZoneMap engine (same format, so BotView MT5 / TradingView and the Telegram charts of the
    scan's data read it unchanged): the nearest standing zones each side of price per timeframe (`arr` = opposite
    zones its move removed, `strong` = 1: every ZoneMap zone passed the confluence rule), the live trend lines and
    the newest broken ones (x = 1, xt = the candle fully past it)."""
    import zonemap as ZM
    nd, px = an.nd, an.price
    zs, ls = [], []
    for tf, (b, res) in zm_analysis(an).items():
        N = len(b)
        live = [z for z in res['zones'] if z['broken'] is None and (z['far'] < px if z['dir'] > 0 else z['far'] > px)]
        for d in (1, -1):
            for z in sorted((z for z in live if z['dir'] == d), key=lambda z: abs(px - z['near']))[:MT5_PER_SIDE]:
                zs.append({'tf': tf, 'side': F.SIDE[d], 'proximal': round(z['near'], nd), 'distal': round(z['far'], nd),
                           'base_start': b[z['base']][0], 'touches': int(z['tested'] is not None), 'arr': z['opp_n'],
                           'strong': 1, 'why': z['why'], 'gap': abs(px - z['near'])})
        for sg in (1, -1):
            mine = [L for L in res['lines'] if L['sg'] == sg]
            brk = [L for L in mine if L['broken']][-ZM_BROKEN_LINES:]
            for L in brk + [L for L in mine if L['end'] is None]:
                rec = {'tf': tf, 'dir': -sg, 'p': round(ZM.line_at(L, N - 1), nd), 's': round(L['slope'], nd + 3),
                       'n': N - 1 - L['a'], 't': b[-1][0]}
                if L['broken']:
                    rec.update(x=1, xt=b[L['end']][0])
                ls.append(rec)
    zs.sort(key=lambda z: z.pop('gap'))
    return {'zones': zs, 'lines': ls, 'fb': [], 'rule': 'zonemap'}


def _arrival_n(S, tf: str, zones, z) -> int:
    """Opposite zones removed when the zone is an ARRIVAL by the line-chart rule (linechart.arrival), else 0."""
    import linechart as LC
    a = LC.arrival(S, tf, zones, z)
    return a['n'] if a else 0


def mt5_view(an: F.FxAnalysis) -> Dict:
    """What the BotViews draw (owner 2026-12-02), per timeframe:
      zones  the owner's zones (ownerzones.detect: the whole pause before the move, broken by a wick): the nearest
             standing ones each side of price; `arr` = opposite zones removed when the zone is an ARRIVAL; `strong` = 1
             when it is original and its move removed an opposite zone (the indicator can hide the others).
      lines  the trend lines by his line-chart rule (linechart.py): the live ones, and the broken ones of the current
             move and the move before (x = 1, xt = the candle that closed beyond it); p = price on the newest closed
             bar of the line's own timeframe (t), s = change per bar, n = bars back to the older pivot.
      fb     a weekly / monthly side without a line of its own: the line read with the pivots of the chart below
             inside the bigger chart's move (never on H4 / D1)."""
    import linechart as LC
    import ownerzones as OZ
    nd, px = an.nd, an.price
    zs, ls, fb, zr, pv = [], [], [], {}, {}
    for tf in MT5_TFS:
        r = an.rows.get(tf)
        if r is None or not r.ok or r.S.n < 12:
            continue
        S = r.S
        pv[tf] = LC.pivots(S)
        zr[tf] = {d: LC.line(S, pv[tf], d) for d in (1, -1)}
        own = OZ.detect(S)
        live = [z for z in own if not z.removed and (z.dist < px if z.dir > 0 else z.dist > px)]
        for d in (1, -1):
            for z in sorted((z for z in live if z.dir == d), key=lambda z: abs(px - z.prox))[:MT5_PER_SIDE]:
                zs.append({'tf': tf, 'side': F.SIDE[d], 'proximal': round(z.prox, nd), 'distal': round(z.dist, nd), 'base_start': z.base_start,
                           'touches': int(z.tested), 'arr': _arrival_n(S, tf, own, z),
                           'strong': int(OZ.strong(own, z) and LC.original(own, z)), 'gap': abs(px - z.prox)})
    zs.sort(key=lambda z: z.pop('gap'))

    def rec(tf, t):
        S = an.rows[tf].S
        return {'tf': tf, 'dir': t.dir, 'p': round(t.at(1), nd), 's': round(t.slope(), nd + 3), 'n': t.a - 1, 't': S.T[1]}
    for tf, r in zr.items():
        S = an.rows[tf].S
        for d in (1, -1):
            for t in LC.history(S, pv[tf], d):            # broken lines stay on the chart (dotted): the first sign of a reversal
                if not t.live:
                    ls.append({**rec(tf, t), 'x': 1, 'xt': S.T[t.broken_at]})
            if r[d] is not None and r[d].live:
                ls.append(rec(tf, r[d]))
            elif tf in ('W1', 'MN'):
                for lo in (('D1',) if tf == 'W1' else ('W1', 'D1')):
                    if lo not in pv:
                        continue
                    lt = LC.borrowed(an.rows[tf].S, pv[tf], an.rows[lo].S, pv[lo], d)
                    if lt is not None and lt.live:
                        fb.append({**rec(lo, lt), 'on': tf})
                        break
    return {'zones': zs, 'lines': ls, 'fb': fb}


def _mt5_safe(an: F.FxAnalysis) -> Optional[Dict]:
    """mt5_view, never failing the scan (None -> the indicator file falls back to the scan's older zones / lines)."""
    try:
        return zonemap_view(an) if ZONE_RULE == 'zonemap' else mt5_view(an)
    except Exception as e:  # noqa: BLE001
        print(f"BotView view: {an.inst.get('sym') or an.inst.get('name')} skipped ({type(e).__name__}: {str(e)[:80]})")
        return None


def detail(an: F.FxAnalysis, hits: List[Dict], sigs: List[Dict]) -> Dict:
    i, nd = an.inst, an.nd
    zs = []
    for tf in C.ENTRY_TFS + C.CONTEXT_TFS:
        r = an.rows[tf]
        if not r.ok:
            continue
        for z in r.zones:
            x = an.dna.get(z.zid)
            if x is None or F.tests(an, z, x) > C.MAX_TOUCHES:
                continue
            lc = F.loc_of(an, z) if tf in C.ENTRY_TFS else None
            zs.append({**F.zone_dict(an, z, x), 'pips': round(abs(an.price - z.prox) / an.pip, 1),
                       'loc': lc.code if lc else 'context', 'loc_ok': lc.ok if lc else None, 'loc_text': lc.text if lc else '3M context level'})
    zs.sort(key=lambda z: z['pips'])
    return {**inst_fields(i), 'price': round(an.price, nd), 'date': an.asof, 'h4': an.date,
            'spread_pips': round(an.spread / an.pip, 1) if an.spread is not None else None,
            'states': {t: an.rows[t].state_name for t in F.ROW_TFS}, 'dirs': {t: an.dirs[t].head for t in C.ENTRY_TFS},
            'curves': {t: round(an.curves[t].value, 1) for t in C.ENTRY_TFS if an.curves[t].ok},
            'ctx3': F.six(an.rows['3M'], an.price, nd), 'zones': zs[:16], 'hits': hits, 'checks': F.nearest_checks(an),
            'signals': [s['kind'] + ' ' + s['tf'] for s in sigs],
            'bars': {tf: pack(_closed(an, tf), n, nd) for tf, n in CHART_BARS.items() if an.rows[tf].S.T[-1]},
            'tls': {tf: Z.tl_export(an.rows[tf], nd) for tf in ('H1', 'H4', 'D1', 'W1', 'MN') if an.rows[tf].ok},
            'mt5': _mt5_safe(an)}


def _closed(an: F.FxAnalysis, tf: str) -> List[Bar]:
    S = an.rows[tf].S
    return [Bar(S.T[j], S.O[j], S.H[j], S.L[j], S.C[j]) for j in range(S.n - 1, 0, -1)]


def lists(res: Dict) -> Dict:
    out = {'demand': {k: [] for k in F.SECTIONS}, 'supply': {k: [] for k in F.SECTIONS}}
    for sym, hh in res['hits'].items():
        b = F.bucket_of(hh)
        if b:
            out[b['side']][b['section']].append(_item(b))
    for side in out:
        for sec in out[side]:
            out[side][sec].sort(key=lambda r: (not r['wl'], not r['loc_ok'], -r['score'], r['pips']))
    return out


def _item(h: Dict) -> Dict:
    keep = ('sym', 'oanda', 'cls', 'group', 'wl', 'px', 'digits', 'tf', 'side', 'type', 'touches', 'score', 'prox', 'dist',
            'pips', 'loc', 'loc_ok', 'loc_text', 'chain_text', 'status', 'label', 'b')
    return {**{k: h.get(k) for k in keep}, 'sec': h['section'], **({'kevin': h['kevin']} if h.get('kevin') else {})}


def public(res: Dict, h4: str, fixture: bool = False, partial: bool = False, extra: Optional[Dict] = None,
           h1: Optional[str] = None) -> Tuple[Dict, Dict[str, Dict]]:
    """(latest.json, {class: detail shard}). h1 = the newest closed H1 bar (the scan's base; None = the H4 bar)."""
    zl = lists(res)
    sig_of = {}
    for s in res['signals'] + res['watch']:
        sig_of.setdefault(s['sym'], s['kind'])
    rows, shards = [], {c: {} for c in C.CLASSES}
    for i in res['uni']:
        an = res['analyses'].get(i['sym'])
        if an is None:
            continue
        hh = res['hits'].get(i['sym'], [])
        b = F.bucket_of(hh)
        rows.append({**{k: v for k, v in inst_fields(an.inst).items() if k not in ('tv',)}, 'px': round(an.price, an.nd),
                     'b': b['b'] if b else 'M', 'z': _item(b) if b else None, 'dir': {t: an.dirs[t].head for t in C.ENTRY_TFS},
                     'states': {t: an.rows[t].state_name for t in F.ROW_TFS},
                     'sp': round(an.spread / an.pip, 1) if an.spread is not None else None, 'sig': sig_of.get(i['sym']), 'k': i['cls']})
        shards[i['cls']][i['sym']] = detail(an, hh, [s for s in res['signals'] + res['watch'] if s['sym'] == i['sym']])
    blocked: Dict[str, int] = {}
    for hh in res['hits'].values():
        for h in hh:
            if h['status'] not in ('BUY', 'SELL'):
                blocked[h['status']] = blocked.get(h['status'], 0) + 1
    groups = []
    for i in res['uni']:
        if i.get('wl') and i['sym'] in res['analyses']:
            if not groups or groups[-1]['name'] != i['group']:
                groups.append({'name': i['group'], 'symbols': []})
            groups[-1]['symbols'].append(i['sym'])
    cls_n = {c: sum(1 for r in rows if r['cls'] == c) for c in C.CLASSES}
    pub = {
        'version': 1, 'generated': now_utc().strftime('%Y-%m-%dT%H:%M:%SZ'), 'h4': h4,
        'h4_close_utc': C.h4_close_utc(h4).strftime('%Y-%m-%dT%H:%M:%SZ') if h4 else None,
        'h1': h1 or None, 'h1_close_utc': C.h1_close_utc(h1).strftime('%Y-%m-%dT%H:%M:%SZ') if h1 else None,
        'fixture': fixture, 'partial': partial, 'broker': 'Pepperstone', 'feed': ('Pepperstone cTrader (OANDA fallback)' if CTF.enabled() else 'OANDA ' + (os.environ.get('OANDA_ENV') or 'practice')),
        'clock': 'Pepperstone server time (GMT+2 winter / GMT+3 summer, day closes 17:00 New York)',
        'config': {'chain': ['MN', 'W1', 'D1', 'H4', 'H1'], 'context': '3M', 'sl_pct': C.SL_PCT, 'approach_h': C.APPROACH_H,
                   'near_h': C.NEAR_H, 'left_bars': C.LEFT_BARS, 'max_spread_frac': C.MAX_SPREAD_FRAC,
                   'soft_reach_pct': C.SOFT_REACH_PCT, 'gold_usd_min_tf': C.GOLD_USD_MIN_TF,
                   'tp_offset_pips': C.TP_OFFSET_PIPS, 'signal_tfs': list(C.SIGNAL_TFS)},
        'counts': {'instruments': len(rows), 'BUY': sum(s['kind'] == 'BUY' for s in res['signals']),
                   'SELL': sum(s['kind'] == 'SELL' for s in res['signals']), 'WATCH': len(res['watch']), 'errors': len(res['errors'])},
        'classes': [{'id': c, 'label': C.CLASS_LABEL[c], 'n': cls_n[c]} for c in C.CLASSES if cls_n[c]],
        'groups': groups, 'signals': res['signals'], 'watch': res['watch'], 'invalidated': [], 'lists': zl,
        'map': rows, 'blocked': dict(sorted(blocked.items(), key=lambda kv: -kv[1])),
        'block_labels': F.BLOCK_LABEL, 'unmapped': [], 'errors': res['errors'], 'disclaimer': DISCLAIMER,
    }
    pub.update(extra or {})
    gen = pub['generated']
    return pub, {c: {'generated': gen, 'instruments': v} for c, v in shards.items() if v}


def _ftmo_names() -> Dict[str, str]:
    try:
        with open(os.path.join(HERE, 'ftmo.json')) as f:
            return json.load(f).get('symbols') or {}
    except (OSError, ValueError):
        return {}


FTMO_NAMES = _ftmo_names()


def mt5_export(shards: Dict[str, Dict], out_dir: str) -> None:
    """public/fx/mt5/<SYM>.txt: the bot's zones + trend lines of one symbol in a plain format the MT5 indicator
    RamanFX_BotView.mq5 reads (no JSON parser in MQL). Lines, ';' separated, times = server-time labels:
        G;<generated>
        Z;tf;side;proximal;distal;base_start;touches
        L;tf;dir;price_at_t;slope_per_bar;bars_back_to_anchor1;t;touches;crossed
    With the instrument's 'mt5' view (mt5_view: the TradingView BotView's picture) the zones are the nearest live ones
    per timeframe with an 8th field (opposite zones removed when the zone is an ARRIVAL, else 0) and a 9th (1 = original
    and its move removed an opposite zone, 0 = a weaker one the indicator may hide), the L lines are the
    line-chart lines (a broken one: crossed = 1 and a 10th field, the time of the candle that closed beyond it), and a
    weekly / monthly side without a line gets the line of the timeframe below:
        F;tf_shown_on;line_tf;dir;price_at_t;slope_per_bar;bars_back_to_anchor1;t"""
    d = os.path.join(out_dir, 'mt5')
    os.makedirs(d, exist_ok=True)
    for js in shards.values():
        for sym, x in (js.get('instruments') or {}).items():
            out = [f"G;{js.get('generated', '')}"]
            v = x.get('mt5')
            if v:
                for z in v.get('zones') or []:
                    out.append(f"Z;{z['tf']};{z['side']};{z['proximal']};{z['distal']};{z.get('base_start') or ''};{z.get('touches', 0)};{z.get('arr', 0)};{z.get('strong', 1)}")
                for t in v.get('lines') or []:
                    out.append(f"L;{t['tf']};{t['dir']};{t['p']};{t['s']:.10f};{t['n']};{t['t']};0;{t.get('x', 0)}" + (f";{t['xt']}" if t.get('x') else ''))
                for t in v.get('fb') or []:
                    out.append(f"F;{t['on']};{t['tf']};{t['dir']};{t['p']};{t['s']:.10f};{t['n']};{t['t']}")
            else:
                for z in x.get('zones') or []:
                    out.append(f"Z;{z.get('tf')};{z.get('side')};{z.get('proximal')};{z.get('distal')};{z.get('base_start') or z.get('made') or ''};{z.get('touches', 0)}")
                for tf, ls in (x.get('tls') or {}).items():
                    for t in ls or []:
                        out.append(f"L;{tf};{t['dir']};{t['p']};{t['s']};{t['n']};{t['t']};{t.get('touches', 0)};{1 if t.get('x') else 0}")
            # also under the FTMO MT5 name (ftmo.json: SPOTCRUDE -> USOIL.cash -> USOIL.txt): the indicator asks for
            # the chart's own symbol without its broker suffix
            alias = (FTMO_NAMES.get(sym) or '').split('.', 1)[0].upper()
            for name in dict.fromkeys([sym, alias]):
                if name:
                    with open(os.path.join(d, f'{name}.txt'), 'w') as f:
                        f.write('\n'.join(out) + '\n')


def write(pub: Dict, shards: Dict[str, Dict], out_dir: str = C.OUT_DIR) -> str:
    os.makedirs(os.path.join(out_dir, 'd'), exist_ok=True)
    for c, js in shards.items():
        _dump(os.path.join(out_dir, 'd', f'{c}.json'), js)
    mt5_export(shards, out_dir)
    for c in C.CLASSES:
        if c not in shards and os.path.exists(os.path.join(out_dir, 'd', f'{c}.json')):
            os.remove(os.path.join(out_dir, 'd', f'{c}.json'))
    path = os.path.join(out_dir, 'latest.json')
    _dump(path, pub)
    return path


def _dump(path: str, obj) -> None:
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f, separators=(',', ':'), ensure_ascii=False, allow_nan=False, default=_json_default)
    os.replace(tmp, path)


def _json_default(o):
    if isinstance(o, float) and not math.isfinite(o):
        return None
    raise TypeError(type(o).__name__)


# ---- Telegram events + dedupe state ----------------------------------------------------------------------------------
def sig_key(s: Dict) -> str:
    return f"{s['sym']}|{s['kind']}|{s['tf']}|{s['side']}|{s['base_start']}"


def zone_key(h: Dict) -> str:
    return f"{h['sym']}|{h['section']}|{h['zid']}"


def gone_reason(res: Dict, old: Dict) -> str:
    an = res['analyses'].get(old['sym'])
    if an is None:
        return 'no data this run'
    r = an.rows.get(old['tf'])
    z = next((z for z in (r.zones if r and r.ok else []) if z.base_start == old['base_start'] and F.SIDE[z.dir] == old['side']), None)
    px, d = an.price, 1 if old['side'] == 'demand' else -1
    if old.get('stop') is not None and d * (px - old['stop']) <= 0:
        return f"price {px:.{an.nd}f} beyond the stop {old['stop']:.{an.nd}f}: invalidated"
    if z is None or z.removed:
        return 'zone removed by a close: invalidated'
    x = an.dna.get(z.zid)
    if x is None:
        return 'zone no longer on the right side of price'
    if F.tests(an, z, x) > 0:
        return 'price reached the entry (zone tested): limit filled or touched — manage the trade on the platform'
    fb = F.first_block(F.zone_rules(an, z, x))
    return f"rule failing now: {F.BLOCK_LABEL.get(fb, fb)}" if fb else 'replaced by a nearer zone'


KEEP_WHEN_FAILING = ('near entry',)     # a limit order stays valid while price drifts away: no cancel / re-send churn


def still_pending(res: Dict, old: Dict) -> bool:
    """The old signal's zone is still there and only KEEP_WHEN_FAILING rules fail (price moved away from the entry,
    on the right side): keep the order quietly instead of 'Cancelled' now and 'NEW' again at the next approach."""
    an = res['analyses'].get(old['sym'])
    if an is None:
        return False
    r = an.rows.get(old['tf'])
    z = next((z for z in (r.zones if r and r.ok else []) if z.base_start == old['base_start'] and F.SIDE[z.dir] == old['side']), None)
    if z is None or z.removed or z.zid not in an.dna:
        return False
    x = an.dna[z.zid]
    if F.tests(an, z, x) > 0 or z.dir * (an.price - z.prox) <= 0:
        return False
    fails = {k.short for k in F.zone_rules(an, z, x) if k.status == F.FAIL}
    return bool(fails) and fails <= set(KEEP_WHEN_FAILING)


def events(res: Dict, state: Dict, now: dt.datetime) -> Tuple[Dict, Dict]:
    """(events, new_state). New BUY / SELL (all), cancelled signals (all), new WATCH and zone in / near of LOCATED
    strong zones (watchlist only, re-sent per zone at most every DEDUPE_HOURS).
    Instruments without an analysis this run (fetch error, time budget, --only) are carried over silently: no
    'Cancelled' for missing data. A signal whose only failing rule is 'near entry' stays (hysteresis). A cancelled
    signal is not re-announced as NEW for DEDUPE_HOURS (cooldown)."""
    prev_sig = state.get('signals') or {}
    prev_watch = set(state.get('watch') or [])
    prev_zone = set(state.get('zones_now') or [])
    sent = dict(state.get('zones_sent') or {})
    cancelled = dict(state.get('cancelled') or {})
    have = set(res['analyses'])
    cutoff = (now - dt.timedelta(hours=C.DEDUPE_HOURS)).isoformat()
    cur = {sig_key(s): s for s in res['signals']}
    held = {k for k in cur if k not in prev_sig and cancelled.get(k, '') >= cutoff}
    for k in held:
        cur.pop(k)
    ev = {'signals': [s for k, s in cur.items() if k not in prev_sig], 'gone': [], 'watch': [], 'zones': []}
    carry: Dict[str, Dict] = {}
    for k, old in prev_sig.items():
        if k in cur:
            continue
        if old.get('sym') not in have or still_pending(res, old):
            carry[k] = old                                  # no data this run / only drifted away: say nothing
            continue
        ev['gone'].append({**old, 'reason': gone_reason(res, old)})
        cancelled[k] = now.isoformat()
    wkeys = {sig_key(s): s for s in res['watch'] if s.get('wl')}
    ev['watch'] = [s for k, s in wkeys.items() if k not in prev_watch]
    sym_of = lambda key: key.split('|', 1)[0]  # noqa: E731
    wcarry = [k for k in prev_watch if sym_of(k) not in have]
    zkeys = {}
    for sym, hh in res['hits'].items():
        for h in hh:
            if h.get('wl') and h['loc_ok'] and h['section'] in ('in', 'near'):
                zkeys[zone_key(h)] = h
    for k, h in zkeys.items():
        if k not in prev_zone and sent.get(k, '') < cutoff:
            ev['zones'].append({**h, 'sec': h['section']})
            sent[k] = now.isoformat()
    sent = {k: v for k, v in sent.items() if v >= (now - dt.timedelta(days=7)).isoformat()}
    keep = ('sym', 'kind', 'tf', 'side', 'base_start', 'entry', 'stop', 'digits')
    week = (now - dt.timedelta(days=7)).isoformat()
    new = {**state, 'signals': {**carry, **{k: {f: s.get(f) for f in keep} for k, s in cur.items()}},
           'watch': sorted(set(wkeys) | set(wcarry)),
           'zones_now': sorted(set(zkeys) | {k for k in prev_zone if sym_of(k) not in have}), 'zones_sent': sent,
           'cancelled': {k: v for k, v in cancelled.items() if v >= week}}
    return ev, new


ALERT_KEYS = ('signals', 'watch', 'zones_now', 'zones_sent', 'cancelled', 'fired_alerts')


# ---- the owner's bot preferences (stock_scanner/prefs.py) and Kevin's plan ---------------------------------------------
def merge_watch(wl: Dict, syms, known: Optional[set]) -> List[str]:
    """Adds the bot's extra watch symbols (Pepperstone names) to the watchlist (section 'BOT WATCH'); returns the
    OANDA names added. Only instruments on the account (known); stock tickers and unknown names are ignored."""
    added = []
    if not known:
        return added
    for sym in syms or []:
        inst = W.map_symbol(f'PEPPERSTONE:{sym}', known)
        if inst and inst not in wl['sections']:
            wl['sections'][inst] = 'BOT WATCH'
            wl['names'].append(inst)
            wl['items'].append({'section': 'BOT WATCH', 'symbol': f'PEPPERSTONE:{sym}', 'instrument': inst})
            added.append(inst)
    return added


def mark_kevin(res: Dict, lvls: List[Dict]) -> int:
    """'kevin' on every signal / watch / zone hit that overlaps a level of Kevin's newest plans (kevin.py)."""
    n = K.annotate(res['signals'] + res['watch'], lvls)
    for hh in res['hits'].values():
        n += K.annotate(hh, lvls, 'prox', 'dist', 'px')
    return n


def alert_inputs(res: Dict) -> Dict[str, Dict]:
    """Per analysed symbol: the latest closed bar (H1, else H4), the located strong zones with their section, the
    price: what prefs.evaluate needs."""
    out = {}
    for sym, an in res['analyses'].items():
        S = an.rows['H1'].S if an.rows.get('H1') is not None and an.rows['H1'].S.n > 1 else an.fine
        bar = {'h': S.H[1], 'l': S.L[1], 'c': S.C[1]} if S.n > 1 else None
        zones = [{'tf': h['tf'], 'side': h['side'], 'prox': h['prox'], 'dist': h['dist'], 'sec': h['section'],
                  'loc_ok': h.get('loc_ok')} for h in res['hits'].get(sym, []) if h.get('loc_ok')]
        out[sym] = {'bar': bar, 'zones': zones, 'price': an.price, 'digits': an.nd}
    return out


def guest_messages(g: Dict, ev: Dict, h4, h1, pub: Optional[Dict], per_sym: Dict, fired_state: Dict, fired_out: List,
                   bootstrap: bool = False, summary: bool = False, digest: bool = False, hourly: bool = True) -> List:
    """One guest's share of a run (guests.py): the new-event alert without their muted / switched-off markets, their own
    fired alerts, the daily summary / H4 digest when forex is on for them. Never the owner's alerts."""
    gm = G.muted(g)
    out = [] if bootstrap else G.hush(N.alert_messages({**ev, 'h4': h4, 'h1': h1}, gm), g, N.urgent(ev, gm))
    for f in G.fired(g, per_sym, fired_state):
        out += G.hush(N.fired_messages([f], hourly=hourly), g, f['alert']['kind'] == 'price')
        fired_state[G.fired_key(g, f['alert']['id'])] = now_utc().isoformat()
        fired_out.append((g, f['alert']['id']))
    if pub is not None and G.wants(g, 'fx'):
        if summary:
            out += G.hush(N.summary_messages(pub), g)
        elif digest:
            out += G.hush([N.digest_message(pub, ev if not bootstrap else {})], g)
    return out


def to_guests(prefs: Optional[Dict], build, what: str) -> None:
    """build(guest, fired_out) -> messages; then their fired alerts are acknowledged (only when sent)."""
    fired_out: List = []
    G.broadcast(lambda g: build(g, fired_out), prefs, what=what)
    for g, aid in fired_out:
        if g.get('_sent'):
            G.alert_fired(g['id'], aid)


def telegram_configured() -> bool:
    return bool(os.environ.get('TELEGRAM_BOT_TOKEN') and os.environ.get('TELEGRAM_CHAT_ID'))


def unsent_state(new_state: Dict, old_state: Dict) -> Dict:
    """The state to save when the Telegram send failed: the alert keys of the OLD state (so the next run sends the
    same events again), everything else (last_h4, summary day) from the new one."""
    out = {k: v for k, v in new_state.items() if k not in ALERT_KEYS and k != 'summary_d1'}
    for k in ALERT_KEYS + ('summary_d1',):
        if k in old_state:
            out[k] = old_state[k]
    return out


def state_path() -> str:
    return os.path.join(C.CACHE, 'state.json')


SCHEDULE_KEYS = ('last_h1', 'last_h4', 'summary_d1', 'digest_h4', 'digest_h4_guests', 'last_h1_crypto')


def _read(path: str) -> Dict:
    try:
        with open(path) as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def load_state(public_path: Optional[str] = None) -> Dict:
    """The cache state (alert dedupe) merged with the committed schedule state (public/fx/state.json): for each of
    SCHEDULE_KEYS the newer value wins, so a lost or evicted actions cache never re-scans / re-sends a summary."""
    st = _read(state_path())
    pub = _read(public_path or C.PUBLIC_STATE)
    for k in SCHEDULE_KEYS:
        if isinstance(pub.get(k), str) and pub[k] > str(st.get(k) or ''):
            st[k] = pub[k]
    return st


def save_public_state(st: Dict, path: Optional[str] = None) -> None:
    """The small committed schedule state (no alert data)."""
    path = path or C.PUBLIC_STATE
    os.makedirs(os.path.dirname(path), exist_ok=True)
    _dump(path, {**{k: st.get(k) for k in SCHEDULE_KEYS}, 'updated': now_utc().strftime('%Y-%m-%dT%H:%M:%SZ')})


def needs_scan(bar: Optional[str], state: Dict, key: str = 'last_h4') -> bool:
    """True when the newest complete candle (H1 for the hourly scan: key 'last_h1') has not been scanned yet
    (catch-up: a late or dropped cron run is picked up by the next one)."""
    return bool(bar) and bar != state.get(key)


def needs_digest(h4: Optional[str], state: Dict, force: bool = False) -> bool:
    """The H4 digest: once per new H4 candle (an hourly scan inside the same H4 bar sends none)."""
    return bool(h4) and (force or h4 != state.get('digest_h4'))


def gh_output(**kv) -> None:
    p = os.environ.get('GITHUB_OUTPUT')
    if p:
        with open(p, 'a') as f:
            for k, v in kv.items():
                f.write(f'{k}={v}\n')


def save_state(st: Dict) -> None:
    os.makedirs(C.CACHE, exist_ok=True)
    _dump(state_path(), st)


def notify_failure(reason: str, state: Dict, notify: bool, log=print) -> None:
    """At most one failure message per day."""
    day = now_utc().date().isoformat()
    log(f'FX scan failed: {reason}')
    if notify and state.get('fail_day') != day:
        N.send([N.SN.kept(N.failure_message(reason))])
        state['fail_day'] = day
        save_state(state)


def fx_closed(t: dt.datetime) -> bool:
    """The forex weekend: Friday 21:00 UTC to Sunday 22:00 UTC (wide enough for both summer and winter time)."""
    wd, h = t.weekday(), t.hour
    return (wd == 4 and h >= 21) or wd == 5 or (wd == 6 and h < 22)


def first_candles(tries: int = 3, pause: float = 5.0, sleep=time.sleep, log=print) -> Tuple[Optional[str], Optional[str]]:
    """(newest H4, newest H1) labels. A refused or failed answer is tried again after a short pause (the host's
    breaker is cleared first), so one bad reply does not fail the whole run. 2026-12-21: OANDA refused the key (401)
    and stopped every run although the bars come from Pepperstone; with the cTrader feed on, the candle clock is read
    from Pepperstone when OANDA does not answer (no token, refused, down)."""
    for i in range(tries):
        try:
            O.token()
            return O.latest_h4(), O.latest_h1()
        except Exception as e:  # noqa: BLE001
            if CTF.enabled():
                log(f'OANDA candle check failed ({type(e).__name__}: {str(e)[:80]}): using Pepperstone for the newest candle')
                return CTF.latest('H4'), CTF.latest('H1')
            if isinstance(e, O.NoToken) or i == tries - 1:
                raise
            SD.report_ok('https://' + O.host())
            sleep(pause * (i + 1))
    return None, None


def newest_h1(log=print) -> Optional[str]:
    """The quick check's newest H1 label: OANDA, else Pepperstone (cTrader feed on)."""
    try:
        O.token()
        return O.latest_h1()
    except Exception as e:  # noqa: BLE001
        if not CTF.enabled():
            raise
        log(f'OANDA candle check failed ({type(e).__name__}): using Pepperstone')
        return CTF.latest('H1')


# ---- OANDA getter ----------------------------------------------------------------------------------------------------
def oanda_bars(i: Dict) -> Tuple[Dict[str, List[Bar]], Optional[float]]:
    out, sp = {}, None
    for tf in C.ENTRY_TFS:
        bars, rec = O.update(i['name'], tf)
        out[tf] = bars
        if tf == 'H4':
            sp = F.typical_spread(O.spreads(rec))
    return out, sp


def make_getter(oanda: Callable[[Dict], Tuple[Dict[str, List[Bar]], Optional[float]]] = None, log=print, get=None) -> BarsGetter:
    """The run's bars getter: OANDA instruments through `oanda` (memoised per run and locked per name, so a leg shared
    by a synthetic cross and its own instrument is fetched once), extra-source instruments through sources/."""
    oanda = oanda or oanda_bars
    memo: Dict[str, Tuple] = {}
    locks: Dict[str, threading.Lock] = {}
    glock = threading.Lock()

    def leg(name: str):
        with glock:
            lk = locks.setdefault(name, threading.Lock())
        with lk:
            if name not in memo:
                memo[name] = oanda({'name': name, 'type': 'CURRENCY', 'sym': name.replace('_', '')})
            return memo[name]

    def bars_of(i: Dict):
        # 2026-11: Pepperstone's own bars (cTrader Open API) first, when the CTRADER_* secrets are set; a symbol the
        # account does not list, or a cTrader failure, falls back to the old feed (logged). Crypto stays on its feeds.
        if CTF.enabled() and i.get('source') != 'crypto':   # USDX too: Pepperstone lists it (no synthetic needed)
            sym = i.get('sym') or W.pepper_symbol(i['name'])
            try:
                out = CTF.bars(sym)
                if len(out.get('H4') or []) >= 50:
                    i['ct'] = True                       # this symbol's bars are Pepperstone's own
                    return out, ct_spread(i, out)
                log(f'{sym}: cTrader has too little H4 history - old feed')
            except CTF.NotListed:
                CTF.STATS.setdefault('not_listed', []).append(sym)
            except Exception as e:  # noqa: BLE001
                CTF.STATS['errors'] += 1
                log(f'{sym}: cTrader failed ({type(e).__name__}: {str(e)[:120]}) - old feed')
        if i.get('source') in (None, 'oanda'):
            return leg(i['name'])
        x = SRC.spec(i.get('sym') or i['name']) or SRC.spec(i['name'])
        if x is None:
            raise ValueError(f"{i['name']}: no source entry")
        return SRC.fetch(x, leg=leg, log=log, get=get)
    return bars_of


def ct_fx_extra() -> List[str]:
    try:
        with open(os.path.join(C.HERE, 'instruments.json')) as f:
            return list(json.load(f).get('ctrader_fx') or [])
    except (OSError, ValueError):
        return []


def ct_spread(i: Dict, out: Dict[str, List[Bar]]) -> Optional[float]:
    """Typical spread for a cTrader-fed symbol: the OANDA cache's measured H4 spreads when there are any (no request),
    else the instruments.json typical spread of an extra-source symbol, else None (the scanner's default)."""
    if i.get('source') in (None, 'oanda'):
        sp = F.typical_spread(O.spreads(O.load(i['name'], 'H4')))
        if sp is not None:
            return sp
    x = SRC.spec(i.get('sym') or i['name'])
    if x is not None:
        return SRC.typical_spread(x, (out.get('H4') or [Bar('', 0, 0, 0, 0)])[-1].c)
    return None


def extra_meta() -> List[Dict]:
    return [SRC.meta(x) for x in SRC.registry()]


def attach_extra(wl: Dict, log=print) -> List[str]:
    """Watchlist symbols OANDA does not serve -> their extra source (instruments.json `extra`)."""
    added = W.attach_extra(wl, {x['sym']: x for x in SRC.registry()})
    if added and log:
        by = {x['name']: x['source'] for x in SRC.registry()}
        n = {k: sum(by.get(a) == k for a in added) for k in ('synthetic', 'crypto', 'yahoo')}
        log(f"extra sources: {len(added)} watchlist symbol(s) not on OANDA scanned from other feeds "
            f"(synthetic {n['synthetic']}, crypto {n['crypto']}, yahoo {n['yahoo']})")
    return added


# ---- selftest --------------------------------------------------------------------------------------------------------
SELFTEST = [  # (Pepperstone symbol, OANDA name, type, start price, vol, seed, watchlist group); seed 'tb+' / 'tb-' = the
    # hand-built textbook BUY / SELL (fixtures/textbook_fx.py), the others random walks (seeds found by a search)
    ('EURUSD', 'EUR_USD', 'CURRENCY', 1.10, 0.0016, 'tb+', 'FX MAJORS'), ('GBPUSD', 'GBP_USD', 'CURRENCY', 1.2, 0.0016, 'tb-', 'FX MAJORS'),
    ('GBPJPY', 'GBP_JPY', 'CURRENCY', 185.0, 0.0016, 827, 'FX CROSSES'),
    ('AUDUSD', 'AUD_USD', 'CURRENCY', 0.68, 0.0016, 63, ''), ('EURCAD', 'EUR_CAD', 'CURRENCY', 1.48, 0.0016, 506, ''),
    ('USDZAR', 'USD_ZAR', 'CURRENCY', 18.2, 0.0016, 72, ''), ('XAUAUD', 'XAU_AUD', 'METAL', 3900.0, 0.0016, 636, 'METALS'),
    ('XAUUSD', 'XAU_USD', 'METAL', 2600.0, 0.0016, 1077, 'METALS'), ('US500', 'SPX500_USD', 'CFD', 5600.0, 0.0016, 4, 'INDICES'),
]


def selftest_universe(seeds: Optional[Dict[str, int]] = None):
    import synth_fx
    import textbook_fx
    insts, data = [], {}
    for sym, name, kind, start, vol, seed, grp in SELFTEST:
        seed = (seeds or {}).get(sym, seed)
        i = {'name': name, 'type': kind, 'pipLocation': -2 if name.endswith('JPY') or name.startswith('XAU') else (0 if kind == 'CFD' else -4),
             'displayPrecision': 3 if name.endswith('JPY') else (2 if name.startswith('XAU') or kind == 'CFD' else 5)}
        insts.append(i)
        data[name] = (textbook_fx.textbook(1 if seed == 'tb+' else -1) if isinstance(seed, str)
                      else synth_fx.instrument(seed, start=start, vol=vol))
    wl = {'names': [n for (_, n, *_r, g) in SELFTEST if g], 'sections': {n: g for (_, n, *_r, g) in SELFTEST if g},
          'items': [{'symbol': f'PEPPERSTONE:{s}', 'instrument': n, 'section': g} for (s, n, *_r, g) in SELFTEST if g],
          'unmapped': [{'symbol': 'PEPPERSTONE:VIX', 'section': 'INDICES', 'note': 'not on OANDA'}], 'source': 'selftest'}
    uni = universe(insts, wl, include_cfd=False)
    return uni, data, wl


def selftest(out_dir: Optional[str] = None, send: bool = False) -> int:
    uni, data, wl = selftest_universe()
    res = run(uni, lambda i: (data[i['name']], 0.6 * C.pip_of(i)), log=None)
    h4 = max(b['H4'][-1].d for b in data.values())
    h1 = max((b['H1'][-1].d for b in data.values() if b.get('H1')), default=None)
    pub, shards = public(res, h4, fixture=True, extra={'unmapped': wl['unmapped'], 'watchlist_source': 'selftest'}, h1=h1)
    if out_dir:
        write(pub, shards, out_dir)
    ev, st = events(res, {'signals': {}}, now_utc())
    msgs = N.alert_messages({**ev, 'h4': h4, 'h1': h1}) + N.summary_messages(pub)
    for m in msgs:
        print(m)
        print('\n' + '-' * 40 + '\n')
    if send:
        N.send(msgs)
    c = pub['counts']
    print(f"selftest: {c['instruments']} instruments, {c['BUY']} BUY, {c['SELL']} SELL, {c['WATCH']} WATCH, "
          f"{sum(len(v) for v in pub['lists']['demand'].values()) + sum(len(v) for v in pub['lists']['supply'].values())} listed, "
          f"{len(msgs)} message(s), max {max(N.u16(m) for m in msgs)} UTF-16 units")
    ok = c['instruments'] == len(uni) and not res['errors'] and all(N.u16(m) <= 4096 for m in msgs)
    return 0 if ok else 1


# ---- on-demand (bot /scan SYM) -----------------------------------------------------------------------------------------
def ondemand_messages(res: Dict, uni: List[Dict], only: str, h1: Optional[str], h4: str) -> List:
    """One card per asked symbol (at most 3): the full rule set on the newest closed candle, nothing written."""
    if not uni:
        return [N.ondemand_missing(only.split(',')[0].strip().upper() or '?', 'not an instrument the FX scanner covers')]
    out = []
    for i in uni[:3]:
        an = res['analyses'].get(i['sym'])
        if an is None:
            out.append(N.ondemand_missing(i['sym'], res['errors'].get(i['sym']) or 'no candles from OANDA'))
            continue
        sigs = [s for s in res['signals'] + res['watch'] if s['sym'] == i['sym']]
        out.append(N.ondemand_card(detail(an, res['hits'].get(i['sym'], []), sigs), sigs, h1 or '', h4))
    return out


def ondemand(res: Dict, uni: List[Dict], only: str, h1: Optional[str], h4: str, notify: bool) -> int:
    msgs = ondemand_messages(res, uni, only, h1, h4)
    if notify and telegram_configured():
        mine = G.ondemand_send(msgs)                       # asked by a guest (input to): the cards go to them
        if mine is not None:
            return 0 if mine else 1
        ok = N.send(msgs)
        print(f'on-demand: {len(msgs)} card(s) ' + ('sent' if ok else 'NOT sent'))
        return 0 if ok else 1
    for m in msgs:
        print(m + '\n' + '-' * 40)
    return 0


# ---- crypto: 24/7 (weekends: a crypto-only run) ----------------------------------------------------------------------
def crypto_latest_h1(get=None) -> Optional[str]:
    """Server-time label of the newest complete BTCUSD H1 candle (the crypto check), None when no source answers."""
    x = SRC.spec('BTCUSD')
    t = SRC.crypto.latest_h1(x, get=get) if x else None
    return C.label(str(int(t)), 'H1', strict=False) if t else None


def needs_crypto_scan(h1: Optional[str], state: Dict) -> bool:
    return needs_scan(h1, state, 'last_h1_crypto')


def crypto_h1_of(res: Dict) -> Optional[str]:
    """Newest H1 label among the analysed crypto instruments."""
    xs = [an.asof for an in res['analyses'].values() if an.inst.get('cls') == 'crypto' and an.asof_h == 1]
    xs += [an.rows['H1'].S.T[1] for an in res['analyses'].values() if an.inst.get('cls') == 'crypto' and an.rows['H1'].S.n > 1]
    return max(xs) if xs else None


def source_counts(res: Dict) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for an in res['analyses'].values():
        k = an.inst.get('source') or 'oanda'
        out[k] = out.get(k, 0) + 1
    return out


def merge_public(old: Dict, new: Dict, syms: set) -> Dict:
    """A crypto-only run's latest.json merged into the last full one: the crypto instruments' rows, signals, watch,
    lists and errors replaced, everything else (forex, the H1 / H4 bars, the summary schedule) kept."""
    if not old or old.get('version') != new.get('version'):
        return new
    keep = lambda xs: [x for x in xs or [] if x.get('sym') not in syms]  # noqa: E731
    out = dict(old)
    out['generated'] = new['generated']
    out['partial'] = bool(old.get('partial'))
    out['signals'] = sorted(keep(old.get('signals')) + new['signals'], key=lambda s: (not s['wl'], -s['score'], abs(s['to_entry_pips'])))
    out['watch'] = sorted(keep(old.get('watch')) + new['watch'], key=lambda s: (not s['wl'], -s['score']))
    out['invalidated'] = keep(old.get('invalidated')) + new.get('invalidated', [])
    rows = {r['sym']: r for r in new['map']}
    m = [rows.pop(r['sym']) if r['sym'] in rows else r for r in old.get('map') or []]
    out['map'] = m + list(rows.values())
    lists = {}
    for side in ('demand', 'supply'):
        lists[side] = {}
        for sec in F.SECTIONS:
            xs = keep(((old.get('lists') or {}).get(side) or {}).get(sec)) + new['lists'][side][sec]
            lists[side][sec] = sorted(xs, key=lambda r: (not r['wl'], not r['loc_ok'], -r['score'], r['pips']))
    out['lists'] = lists
    out['errors'] = {**{k: v for k, v in (old.get('errors') or {}).items() if k not in syms}, **new['errors']}
    cls_n = {c: sum(1 for r in out['map'] if r['cls'] == c) for c in C.CLASSES}
    out['classes'] = [{'id': c, 'label': C.CLASS_LABEL[c], 'n': cls_n[c]} for c in C.CLASSES if cls_n[c]]
    out['counts'] = {'instruments': len(out['map']), 'BUY': sum(s['kind'] == 'BUY' for s in out['signals']),
                     'SELL': sum(s['kind'] == 'SELL' for s in out['signals']), 'WATCH': len(out['watch']), 'errors': len(out['errors'])}
    out['crypto_h1'] = new.get('crypto_h1')
    if not out.get('groups'):
        out['groups'] = new.get('groups') or []
    return out


def crypto_universe(wl: Optional[Dict] = None) -> List[Dict]:
    wl = wl or W.load(None)
    attach_extra(wl, log=None)
    return [i for i in universe([], wl, include_cfd=False, extra=extra_meta()) if i['cls'] == 'crypto']


def crypto_main(a) -> int:
    """Crypto-only scan (the forex market is closed; crypto trades 24/7): the crypto watchlist instruments, the
    instant alerts only (no H4 digest / daily summary: those follow the forex candles), merged into public/fx."""
    t0 = time.time()
    SD.set_budget(C.BUDGET_MIN)
    state = load_state()
    notify = not a.no_notify
    ch1 = crypto_latest_h1()
    if not (a.force or a.only) and not needs_crypto_scan(ch1, state):
        print(f'crypto: no new H1 candle since {ch1}: nothing to do')
        return 0
    uni = crypto_universe()
    if a.only:
        want = {s.strip().upper() for s in a.only.split(',') if s.strip()}
        uni = [i for i in uni if i['sym'].upper() in want or i['name'].upper() in want]
    print(f'crypto-only scan: {len(uni)} instruments, newest H1 {ch1} server time')
    res = run(uni, make_getter(), workers=a.workers)
    if CTF.enabled():
        log_ct = sum(1 for i in uni if i.get('ct'))
        print(f'cTrader feed: {log_ct}/{len(uni)} symbols from Pepperstone, {CTF.STATS}')
    have = len(res['analyses'])
    print(f'analysed {have}/{len(uni)} in {time.time() - t0:.0f}s; {len(res["errors"])} errors')
    for s_, e in list(res['errors'].items())[:15]:
        print(f'  {s_}: {e}')
    if not uni or have < max(1, C.MIN_COVERAGE * len(uni)):
        notify_failure(f'crypto: only {have}/{len(uni)} instruments have data; nothing published', state, notify)
        return 2
    prefs = P.fetch(log=print)
    old = _read(os.path.join(C.OUT_DIR, 'latest.json'))
    h4, h1 = old.get('h4') or res['analyses'][next(iter(res['analyses']))].date, old.get('h1')
    pub, shards = public(res, h4, h1=h1, extra={'unmapped': old.get('unmapped') or [], 'crypto_h1': crypto_h1_of(res) or ch1,
                                                 'sources': {**(old.get('sources') or {})}})
    bootstrap = 'signals' not in state
    ev, new_state = events(res, state, now_utc())
    pub['invalidated'] = [{k: g.get(k) for k in ('sym', 'kind', 'tf', 'side', 'entry', 'reason')} for g in ev['gone']]
    merged = merge_public(old, pub, set(res['analyses']))   # an instrument without data keeps its last full-scan rows
    if not a.no_write and not a.only:
        write_partial(merged, shards)
        print('wrote', os.path.join(C.OUT_DIR, 'latest.json'), '(crypto merged)')
    muted, quiet = P.muted_set(prefs), P.in_quiet(prefs)
    hush = lambda ms, loud=False: [N.SN.silenced(m, quiet and not loud) for m in ms]  # noqa: E731
    msgs = [] if bootstrap or C.ALERTS == 'zonemap' else hush(N.alert_messages({**ev, 'h4': h4, 'h1': ch1}, muted), N.urgent(ev, muted))
    fired_before = dict(state.get('fired_alerts') or {})
    fired = [] if a.only else P.evaluate(prefs, alert_inputs(res), fired_before)
    for f in fired:
        msgs += hush(N.fired_messages([f], hourly=True), f['alert']['kind'] == 'price')
        fired_before[str(f['alert']['id'])] = now_utc().isoformat()
    new_state['fired_alerts'] = fired_before
    ok = True
    if notify and msgs:
        ok = N.send(msgs) or not telegram_configured()
    elif msgs:
        for m in msgs:
            print(m + '\n' + '-' * 40)
    if not ok:
        print('Telegram send failed: alert state kept, the events are sent again next run')
        new_state = unsent_state(new_state, state)
    elif notify and telegram_configured():
        for f in fired:
            P.alert_fired(f['alert']['id'], log=print)
    if notify and ok and not a.only and not bootstrap and C.ALERTS != 'zonemap':
        per_sym = alert_inputs(res)
        to_guests(prefs, lambda g, fo: guest_messages(g, ev, h4, ch1, None, per_sym, new_state['fired_alerts'], fo), 'crypto scan')
    if not a.only:
        import fxzonemap as ZA                           # ZoneMap alerts for the crypto watchlist (weekends included)
        ZA.run(res, prefs, N.send, notify=notify, write=not a.no_write)
    for k in ('last_h1', 'last_h4', 'summary_d1', 'digest_h4'):
        if k in state:
            new_state[k] = state[k]
    if not a.only:
        new_state['last_h1_crypto'] = max(crypto_h1_of(res) or '', ch1 or '') or state.get('last_h1_crypto')
    save_state(new_state)
    if not a.no_write and not a.only:
        save_public_state(new_state)
    print(f'crypto done in {time.time() - t0:.0f}s: {len(ev["signals"])} new signals, {len(ev["gone"])} cancelled, '
          f'{len(ev["zones"])} zone alerts, {len(msgs)} message(s)')
    return 0


def write_partial(pub: Dict, shards: Dict[str, Dict], out_dir: Optional[str] = None) -> None:
    """latest.json + only the given class shards (the others stay as the last full scan wrote them)."""
    out_dir = out_dir or C.OUT_DIR
    os.makedirs(os.path.join(out_dir, 'd'), exist_ok=True)
    for c, js in shards.items():
        _dump(os.path.join(out_dir, 'd', f'{c}.json'), js)
    mt5_export(shards, out_dir)
    _dump(os.path.join(out_dir, 'latest.json'), pub)


# ---- main ------------------------------------------------------------------------------------------------------------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--force', action='store_true', help='scan even when no new H1 candle closed')
    ap.add_argument('--only', default='', help='comma-separated Pepperstone symbols or OANDA names')
    ap.add_argument('--no-notify', action='store_true')
    ap.add_argument('--no-write', action='store_true')
    ap.add_argument('--ondemand', action='store_true',
                    help='with --only: the bot asked for this scan (/scan SYM): send ONE result card per symbol, write and '
                         'mark nothing (no public files, no alert state, no prefs alerts)')
    ap.add_argument('--summary', action='store_true', help='send the daily summary now')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--preview-telegram', action='store_true',
                    help='print the alert, H4 digest and daily summary of the published public/fx/latest.json; sends nothing')
    ap.add_argument('--preview-from', default='', help='--preview-telegram: another latest.json (e.g. fixtures/sample)')
    ap.add_argument('--workers', type=int, default=int(os.environ.get('FX_WORKERS') or 4))
    ap.add_argument('--notify-failure', default='', help='send one "FX scan failed" Telegram message (workflow steps)')
    ap.add_argument('--check', action='store_true',
                    help='only check whether a new H1 candle needs scanning (prints it, sets the GitHub output scan=true/false, '
                         'crypto=true when only the 24/7 crypto instruments have a new H1 candle: weekends)')
    ap.add_argument('--crypto', action='store_true',
                    help='crypto-only scan (weekends: the forex market is closed, crypto trades 24/7); merges into public/fx')
    a = ap.parse_args(argv)
    if a.check:
        st = load_state()
        try:
            h1 = newest_h1()
        except Exception as e:  # noqa: BLE001  (no token / OANDA down: let the full run report it, once a day)
            print(f'check failed ({type(e).__name__}): running the scan step to report it')
            gh_output(scan='true', crypto='false')
            return 0
        need = needs_scan(h1, st, 'last_h1')
        print(f"newest H1 {h1} server time, last scanned {st.get('last_h1')}: " + ('scan' if need else 'nothing to do'))
        if not need:
            ch1 = crypto_latest_h1()
            if needs_crypto_scan(ch1, st):
                print(f"crypto: newest H1 {ch1} server time, last scanned {st.get('last_h1_crypto')}: crypto-only scan")
                gh_output(scan='true', crypto='true', h1=ch1 or '')
                return 0
        gh_output(scan='true' if need else 'false', crypto='false', h1=h1 or '')
        return 0
    if a.notify_failure:
        notify_failure(a.notify_failure, load_state(), True)
        return 0
    if a.selftest:
        return selftest(os.path.join(HERE, 'fixtures', 'sample'))
    if a.preview_telegram:
        src = a.preview_from or os.path.join(C.OUT_DIR, 'latest.json')
        if not os.path.exists(src):
            src = os.path.join(HERE, 'fixtures', 'sample', 'latest.json')
        with open(src) as f:
            pub = json.load(f)
        print(f'(from {os.path.relpath(src)})')
        for kind, msgs in N.preview_messages(pub).items():
            print(f'===== {kind} =====')
            N.SN.print_messages(msgs) if msgs else print('(nothing to send)')
        return 0
    if a.crypto:
        return crypto_main(a)
    t0 = time.time()
    SD.set_budget(C.BUDGET_MIN)
    state = load_state()
    notify = not a.no_notify
    try:
        h4, h1 = first_candles()
    except O.NoToken as e:
        notify_failure(str(e), state, notify)
        return 2
    except Exception as e:  # noqa: BLE001
        why = f'{"OANDA and Pepperstone" if CTF.enabled() else "OANDA"} not reachable ({type(e).__name__}: {str(e)[:100]})'
        if fx_closed(now_utc()):
            # 2026-11-14: OANDA answered 401 for a while after the Friday close; nothing to scan then, so no alarm
            print(f'FX scan skipped (market closed): {why}')
            return 0
        streak = int(state.get('fail_streak') or 0) + 1
        state['fail_streak'] = streak
        save_state(state)
        notify_failure(why, state, notify and streak >= 2)   # one bad run is a blip: tell the owner on the second
        return 2
    if state.get('fail_streak'):
        state['fail_streak'] = 0
    if not h4:
        print('no complete H4 candle returned')
        return 0
    if h1 and C.h4_bucket(h1) < h4:
        h1 = None                                           # an H1 answer older than the H4 one: scan on H4
    if not needs_scan(h1 or h4, state, 'last_h1' if h1 else 'last_h4') and not (a.force or a.summary or a.only):
        print(f'no new H1 candle since {h1 or h4} (server time): nothing to do')
        return 0
    instruments, src = O.account_instruments(log=print)
    known = {i['name'] for i in instruments} if src != 'fallback' else None
    wl = W.load(known)
    prefs = P.fetch(log=print)                           # once per run; None = exactly as without the bot prefs
    added = merge_watch(wl, P.watch_syms(prefs), known)
    if added:
        print(f"prefs: {len(added)} extra watch symbol(s) merged: {', '.join(added)}")
    attach_extra(wl)
    if wl['unmapped']:
        print(f"watchlist ({wl['source']}): {len(wl['unmapped'])} not on OANDA: " + ', '.join(u['symbol'] for u in wl['unmapped']))
    else:
        print(f"watchlist ({wl['source']}): 0 not on OANDA (every symbol has a feed)")
    uni = universe(instruments, wl, extra=extra_meta())
    if a.only:
        want = {s.strip().upper() for s in a.only.split(',') if s.strip()}
        uni = [i for i in uni if i['sym'].upper() in want or i['name'].upper() in want]
    print(f'{len(uni)} instruments ({src} list, watchlist {len(wl["names"])} from {wl["source"]}), newest H1 {h1}, H4 {h4} server time')
    res = run(uni, make_getter(), workers=a.workers)
    if CTF.enabled():
        log_ct = sum(1 for i in uni if i.get('ct'))
        print(f'cTrader feed: {log_ct}/{len(uni)} symbols from Pepperstone, {CTF.STATS}')
    have = len(res['analyses'])
    print(f'analysed {have}/{len(uni)} in {time.time() - t0:.0f}s; {len(res["errors"])} errors')
    if O.DROPPED:
        print(f'warning: dropped {sum(O.DROPPED.values())} misaligned candle(s) older than {O.STRICT_DAYS} days: '
              + ', '.join(f'{k} x{v}' for k, v in sorted(O.DROPPED.items())[:5]))
    if C.MISALIGNED_MN:
        print(f'warning: {len(C.MISALIGNED_MN)} MN candle(s) not at the 1st 00:00 server time (accepted within 12 h), e.g. '
              + ', '.join(sorted(C.MISALIGNED_MN)[:3]))
    for s, e in list(res['errors'].items())[:15]:
        print(f'  {s}: {e}')
    if a.ondemand:
        return ondemand(res, uni, a.only, h1, h4, notify)
    if have < max(1, C.MIN_COVERAGE * len(uni)):
        notify_failure(f'only {have}/{len(uni)} instruments have data; nothing published', state, notify)
        return 2
    nk = mark_kevin(res, K.load(log=print))
    if nk:
        print(f"kevin: {nk} scanner zone(s) / signal(s) also in Kevin's plan")
    pub, shards = public(res, h4, partial=SD.over_budget(), extra={
        'unmapped': wl['unmapped'], 'watchlist_source': wl['source'], 'instrument_source': src,
        'sources': source_counts(res), 'crypto_h1': crypto_h1_of(res) or state.get('last_h1_crypto')}, h1=h1)
    bootstrap = 'signals' not in state
    ev, new_state = events(res, state, now_utc())
    pub['invalidated'] = [{k: g.get(k) for k in ('sym', 'kind', 'tf', 'side', 'entry', 'reason')} for g in ev['gone']]
    if not a.no_write and not a.only:
        print('wrote', write(pub, shards))
    eur = res['analyses'].get('EURUSD') or next(iter(res['analyses'].values()))
    d1 = eur.rows['D1'].S.T[1] if eur.rows['D1'].S.n > 1 else ''
    msgs = []
    if notify and telegram_configured():
        N.SN.NEWS = N.SN.load_news('fx')                 # 'Big news: US inflation report in 20 min' on the cards of affected pairs
    muted, quiet = P.muted_set(prefs), P.in_quiet(prefs)
    if prefs is not None:
        print(f"prefs applied: {len(muted)} muted now{' (' + ', '.join(sorted(muted)[:8]) + ')' if muted else ''}, "
              f"quiet hours {'ON (non-urgent messages silent)' if quiet else 'off'}")
    hush = lambda ms, loud=False: [N.SN.silenced(m, quiet and not loud) for m in ms]  # noqa: E731
    fired_before = dict(state.get('fired_alerts') or {})
    fired = [] if a.only else P.evaluate(prefs, alert_inputs(res), fired_before)
    old_alerts = C.ALERTS != 'zonemap'                   # owner 2026-12-31: all alerts from ZoneMap (fxzonemap.py)
    if not old_alerts:
        pass
    elif bootstrap:
        msgs += hush([f"<b>Forex scanner</b> · now running\n"
                      + N.SN.block([f"● Watching {len(uni)} markets · {N.SN._n(pub['counts']['BUY'], 'buy signal', 'buy signals')}, "
                                    f"{N.SN._n(pub['counts']['SELL'], 'sell signal', 'sell signals')} right now",
                                    '● From here on you get only what is new, plus a daily summary'])
                      + '\n' + N.foot()])
    else:
        msgs += hush(N.alert_messages({**ev, 'h4': h4, 'h1': h1}, muted), N.urgent(ev, muted))
    for f in fired:                                      # one calm message per fired user alert
        msgs += hush(N.fired_messages([f], hourly=bool(h1)), f['alert']['kind'] == 'price')
        fired_before[str(f['alert']['id'])] = now_utc().isoformat()
    if fired:
        print(f"prefs: {len(fired)} alert(s) fired: " + ', '.join(f"{f['sym']} {f['alert']['kind']}" for f in fired))
    month = (now_utc() - dt.timedelta(days=30)).isoformat()
    new_state['fired_alerts'] = {k: v for k, v in fired_before.items() if v >= month}
    summary = a.summary or (not a.only and (bootstrap or (d1 and d1 != state.get('summary_d1'))))
    if summary:
        if old_alerts and (N.has_setups(pub) or a.summary):   # owner 2026-12-17: no 'No trades today' message
            msgs += hush(N.summary_messages(pub))
        new_state['summary_d1'] = d1
    # hourly scans inside the same H4 bar: the instant alert only (above, [] when nothing is new); the digest once
    # per new H4 candle, the daily summary once per new D1 candle
    # owner 2026-11-04: the check every hour (FX_DIGEST_EVERY=H1, default) or every 4 hours (H4); guests keep H4
    every_h1 = C.DIGEST_EVERY == 'H1' and bool(h1)
    dkey = h1 if every_h1 else h4
    guest_digest = bool(C.H4_DIGEST and not a.only and h4 and (a.force or h4 != state.get('digest_h4_guests', state.get('digest_h4'))))
    digest = bool(C.H4_DIGEST and not a.only and needs_digest(dkey, state, a.force))
    if digest:
        # the daily summary already is this candle's overview; owner 2026-12-17: the check is sent only when this
        # run found something new (never 'No new trades' / 'nothing new')
        if old_alerts and not summary and not bootstrap and N.has_new(ev):
            msgs += hush([N.digest_message(pub, ev, hourly=every_h1)])
        new_state['digest_h4'] = dkey
    if guest_digest:
        new_state['digest_h4_guests'] = h4
    ok = True
    if notify and msgs:
        ok = N.send(msgs) or not telegram_configured()
    elif msgs:
        for m in msgs:
            print(m + '\n' + '-' * 40)
    if not ok:
        print('Telegram send failed: alert state kept, the events are sent again next run')
        new_state = unsent_state(new_state, state)
    elif notify and telegram_configured():
        for f in fired:
            P.alert_fired(f['alert']['id'], log=print)
    if notify and ok and not a.only and old_alerts:
        per_sym = alert_inputs(res)
        to_guests(prefs, lambda g, fo: guest_messages(g, ev, h4, h1, pub, per_sym, new_state['fired_alerts'], fo, bootstrap,
                                                      bool(summary), guest_digest, bool(h1)), 'FX scan')
    if not a.only:                                       # Raja arrival / realignment alerts (own state, own day cap)
        quiet_old = notify and old_alerts                # their data / state still update, their messages only with FX_ALERTS=all
        FA.run(res, prefs, N.send, notify=quiet_old, write=not a.no_write)
        import fxtrend as FT                             # FX 2: daily / weekly direction change (Raja L3)
        FT.run(res, prefs, N.send, notify=quiet_old, write=not a.no_write)
        if not a.no_write:
            import fxbias as FB                          # seasonality of every scanned symbol (public/fx/season.json)
            FB.write_season(res.get('analyses') or {})
        import fxfresh as FR                             # new areas after a big move (FTMO list), H1 .. MN
        FR.run(res, prefs, N.send, notify=quiet_old, write=not a.no_write)
        import fxradar as RD                             # RamanFX Radar: every market between its two areas + the results log
        RD.run(shards, prefs, N.send, notify=quiet_old, write=not a.no_write)
        import fxzonemap as ZA                           # ZoneMap alerts: zone reached, trend line / all-time high-low broken, new zone
        ZA.run(res, prefs, N.send, notify=notify, write=not a.no_write)
    if a.only:
        new_state['last_h4'] = state.get('last_h4')        # a partial run never marks the H1 / H4 bar as scanned
        new_state['last_h1'] = state.get('last_h1')
    else:
        new_state['last_h4'] = h4
        new_state['last_h1'] = h1 or state.get('last_h1')
        new_state['last_h1_crypto'] = max(crypto_h1_of(res) or '', state.get('last_h1_crypto') or '') or None
    save_state(new_state)
    if not a.no_write and not a.only:
        save_public_state(new_state)
    print(f'done in {time.time() - t0:.0f}s: {len(ev["signals"])} new signals, {len(ev["gone"])} cancelled, '
          f'{len(ev["zones"])} zone alerts, {len(msgs)} message(s)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
