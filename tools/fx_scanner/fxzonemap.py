"""ZoneMap alerts (owner 2026-12-31, first revision): Telegram alerts from the ZoneMap zones and trend lines (the
TradingView indicator RamanFX ZoneMap 3.27; engine: stock_scanner/zonemap.py), on the watchlist markets, H1 .. MN.

    reach     price came back to a ZoneMap zone for the first time (its first touch of the near edge)
    line      a ZoneMap trend line was broken (a whole candle beyond it)
    zone      a new ZoneMap zone was confirmed (and why: it removed an opposite zone / a trend line / made an
              all-time high or low)
    ath       an all-time high / low line was broken (D1, W1, MN: the history that is loaded is the reference)

Each event once (state: public/fx/zonemap_alerts.json, data branch), only when its candle is one of the newest closed
candles of its timeframe (a missed run does not replay old news). One Telegram message per run, owner only, mutes and
quiet hours honoured. The first run only seeds the state. Never raises into the scan.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from typing import Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
STOCK = os.path.join(os.path.dirname(HERE), 'stock_scanner')
for _p in (HERE, STOCK):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import fxcfg as C  # noqa: E402

STATE = os.path.join(C.OUT_DIR, 'zonemap_alerts.json')
TFS = ('H1', 'H4', 'D1', 'W1', 'MN')
RECENT = {'H1': 3, 'H4': 2, 'D1': 2, 'W1': 1, 'MN': 1}   # the event's candle is one of the newest closed ones
ATH_TFS = ('D1', 'W1', 'MN')
KINDS = ('reach', 'line', 'zone', 'ath')
ZONE_NEW = 12                                         # a zone whose move is within the newest 12 candles
KEEP_DAYS = 60
TF_WORD = {'H1': '1H', 'H4': '4H', 'D1': 'daily', 'W1': 'weekly', 'MN': 'monthly'}
WHY_WORD = {'opp': 'removed an opposite zone', 'line': 'broke a trend line', 'ath': 'made a new all-time high / low'}


def _fmt(v: float, nd: int) -> str:
    return f'{v:,.{nd}f}'


def events_of(sym: str, an, zm: Dict, nd: int) -> List[Dict]:
    """The ZoneMap events of one instrument whose candle is among the newest closed candles of its timeframe."""
    out = []
    for tf in TFS:
        if tf not in zm:
            continue
        b, res = zm[tf]
        N = len(b)
        if N < 40:
            continue
        lo = N - RECENT[tf]                              # candles lo .. N-1 are new
        lab = lambda i: b[i][0]                          # noqa: E731
        for z in res['zones']:
            zid = f"{sym}|{tf}|{z['dir']}|{lab(z['base'])}"
            side = 'demand' if z['dir'] > 0 else 'supply'
            near, far = _fmt(z['near'], nd), _fmt(z['far'], nd)
            # a new zone: ZoneMap decides it within ~10 candles of its move (stay-away, move length): any standing
            # zone whose move is that recent is news the first time it shows (the state keeps it from repeating)
            if z['broken'] is None and z['move'] >= N - ZONE_NEW:
                out.append({'kind': 'zone', 'id': zid, 'sym': sym, 'tf': tf, 'side': side, 'near': near, 'far': far,
                            'why': z['why'], 'bar': lab(z['move'])})
            t = z['tested']
            if t is not None and lo <= t < N and (z['broken'] is None or z['broken'] > t):
                out.append({'kind': 'reach', 'id': zid, 'sym': sym, 'tf': tf, 'side': side, 'near': near, 'far': far,
                            'why': z['why'], 'bar': lab(t), 'inside': z['broken'] is None})
        for L in res['lines']:
            if L['broken'] and L['end'] is not None and lo <= L['end'] < N:
                out.append({'kind': 'line', 'id': f"{sym}|{tf}|{L['sg']}|{lab(L['a'])}", 'sym': sym, 'tf': tf,
                            'dir': 'down' if L['sg'] == 1 else 'up', 'since': lab(L['a']), 'bar': lab(L['end'])})
        if tf in ATH_TFS:
            for x in res['ath']:
                if lo <= x['b'] < N:
                    out.append({'kind': 'ath', 'id': f"{sym}|{tf}|{x['k']}|{lab(x['a'])}", 'sym': sym, 'tf': tf,
                                'hi': x['k'] > 0, 'level': _fmt(x['p'], nd), 'since': lab(x['a']), 'bar': lab(x['b'])})
    return out


def current(res: Dict) -> List[Dict]:
    """Every recent ZoneMap event of the watchlist markets (the scan's own analyses: no extra requests)."""
    import fxscan as X
    out = []
    for sym, an in (res.get('analyses') or {}).items():
        inst = getattr(an, 'inst', {}) or {}
        if not (inst.get('wl') or inst.get('source') == 'ctrader'):
            continue
        try:
            out += events_of(sym, an, X.zm_analysis(an), an.nd)
        except Exception:  # noqa: BLE001
            continue
    order = {'reach': 0, 'line': 1, 'ath': 2, 'zone': 3}
    tfo = {tf: i for i, tf in enumerate(reversed(TFS))}
    return sorted(out, key=lambda x: (order[x['kind']], tfo[x['tf']], x['sym']))


def fresh(cur: List[Dict], st: Dict) -> List[Dict]:
    """The events not alerted before (kind + id); updates st['seen']."""
    seen = st.setdefault('seen', {})
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    out = []
    for x in cur:
        k = f"{x['kind']}|{x['id']}"
        if k not in seen:
            out.append(x)
            seen[k] = now
    cut = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=KEEP_DAYS)).isoformat()
    st['seen'] = {k: v for k, v in seen.items() if v >= cut}
    return out


def _day(lbl: str) -> str:
    try:
        t = dt.datetime.fromisoformat(lbl[:16])
        return t.strftime('%b %-d %Y') if t.hour == 0 and t.minute == 0 else t.strftime('%b %-d %H:%M')
    except ValueError:
        return lbl[:16]


def item_line(x: Dict) -> str:
    """One event in plain words."""
    import notify as SN
    tf = TF_WORD.get(x['tf'], x['tf'])
    e = SN.esc
    if x['kind'] == 'reach':
        mk = '🟢' if x['side'] == 'demand' else '🔴'
        what = e(f"price reached the {tf} {x['side']} zone ") + SN.code(f"{x['near']} – {x['far']}")
        if not x.get('inside'):
            what += e(' (and went through it)')
    elif x['kind'] == 'line':
        mk = '📉' if x['dir'] == 'up' else '📈'
        what = e(f"the {tf} {x['dir']} trend line (from {_day(x['since'])}) is broken")
    elif x['kind'] == 'ath':
        mk = '🚀' if x['hi'] else '🕳'
        what = e(f"{tf} all-time {'high' if x['hi'] else 'low'} ") + SN.code(x['level']) + e(f" (from {_day(x['since'])}) is broken")
    else:
        mk = '🟩' if x['side'] == 'demand' else '🟥'
        why = ', '.join(WHY_WORD[w] for w in x.get('why') or [] if w in WHY_WORD)
        what = e(f"new {tf} {x['side']} zone ") + SN.code(f"{x['near']} – {x['far']}") + (e(f' · {why}') if why else '')
    return f"{mk} {SN.title(x['sym'])} · {what}"


def message(items: List[Dict]) -> str:
    import notify as SN
    head = f"<b>ZoneMap</b> · {len(items)} new" if len(items) > 1 else '<b>ZoneMap</b>'
    foot = SN.footer('Pepperstone', None, C.LOCAL_TZ)
    shown = [item_line(x) for x in items]
    total = len(shown)
    while True:
        more = total - len(shown)
        text = '\n'.join([head] + shown + ([f'+{more} more'] if more else [])) + '\n' + foot
        if SN.u16(text) <= SN.SAFE or len(shown) <= 1:
            break
        shown = shown[:-1]
    return text if SN.u16(text) <= SN.SAFE else SN._cut(text, SN.SAFE)


def run(res: Dict, prefs: Optional[Dict], send, notify: bool = True, write: bool = True, log=print, path: str = STATE) -> int:
    try:
        import prefs as P
        import notify as SN
        try:
            with open(path) as f:
                st = json.load(f)
        except (OSError, ValueError):
            st = {}
        boot = 'seen' not in st
        cur = current(res)
        new = fresh(cur, st)
        muted = P.muted_set(prefs)
        new = [x for x in new if x['sym'] not in muted]
        st['current'] = cur[:200]
        st['updated'] = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        n = 0
        if new and not boot:
            msg = SN.silenced(message(new), P.in_quiet(prefs))
            if notify:
                n = 1 if send([msg]) else 0
            else:
                print(msg)
        if write:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path + '.tmp', 'w') as f:
                json.dump(st, f, separators=(',', ':'))
            os.replace(path + '.tmp', path)
        log(f"ZoneMap alerts: {len(cur)} recent event(s), {len(new)} new" + (' - first run: seeded' if boot else f', {n} message(s)'))
        return n
    except Exception as e:  # noqa: BLE001
        log(f'ZoneMap alerts: skipped ({type(e).__name__}: {str(e)[:120]})')
        return 0
