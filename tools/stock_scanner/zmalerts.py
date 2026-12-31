"""ZoneMap alerts, shared by the FX scan (fx_scanner/fxzonemap.py: H1 .. MN, hourly) and the stock scan
(stock_zonemap.py: D1 .. 12M, daily): the events of the ZoneMap zones and trend lines (zonemap.py) and their Telegram
cards, worded the way the zones and lines are taught (basing, explosive move away, stay-away; what the zone removed).

    reach     price came back to a ZoneMap zone for the first time (its first touch of the near edge)
    near      'heading to': price within one typical candle (of the pace timeframe) of a fresh zone, a live trend line
              or the all-time high / low, and moving toward it
    line      a ZoneMap trend line was broken (a whole candle beyond it)
    zone      a new ZoneMap zone (and why: it removed an opposing zone / a trend line / made an all-time high or low)
    ath       an all-time high / low line was broken

Each event once (fresh(): the caller keeps the state), only when its candle is one of the newest closed candles.
"""
from __future__ import annotations

import datetime as dt
import json
import os
from typing import Dict, List, Optional

KINDS = ('reach', 'line', 'zone', 'ath', 'near')
NEAR = 1.0                     # 'heading to': within one typical candle of the pace timeframe
ZONE_NEW = 12                  # a zone whose move is within the newest 12 candles is news
KEEP_DAYS = 60
TF_WORD = {'H1': '1H', 'H4': '4H', 'D1': 'daily', 'W1': 'weekly', 'MN': 'monthly', '3M': '3-month', '6M': '6-month',
           '12M': '12-month'}
ORDER = {'reach': 0, 'line': 1, 'ath': 2, 'near': 3, 'zone': 4}


def _fmt(v: float, nd: int) -> str:
    return f'{v:,.{nd}f}'


def events_of(sym: str, zm: Dict, nd: int, tfs, recent: Dict, ath_tfs, zone_new: int = ZONE_NEW, market: str = 'fx') -> List[Dict]:
    """The ZoneMap events of one instrument whose candle is among the newest closed candles of its timeframe."""
    import zonemap as ZM
    out = []
    for tf in tfs:
        if tf not in zm:
            continue
        b, res = zm[tf]
        N = len(b)
        if N < 40:
            continue
        lo = N - recent[tf]                              # candles lo .. N-1 are new
        lab = lambda i: b[i][0]                          # noqa: E731
        for z in res['zones']:
            zid = f"{sym}|{tf}|{z['dir']}|{lab(z['base'])}"
            side = 'demand' if z['dir'] > 0 else 'supply'
            near, far = _fmt(z['near'], nd), _fmt(z['far'], nd)
            how = {'base_n': z.get('base_n', 1), 'move_x': z.get('move_x', 0), 'stay': z.get('stay', 0)}
            # a new zone: ZoneMap decides it within ~10 candles of its move (stay-away, move length): any standing
            # zone whose move is that recent is news the first time it shows (the state keeps it from repeating)
            if z['broken'] is None and z['move'] >= N - zone_new:
                out.append({'kind': 'zone', 'id': zid, 'sym': sym, 'tf': tf, 'side': side, 'near': near, 'far': far,
                            'why': z['why'], 'bar': lab(z['move']), 'fresh': z['tested'] is None, **how})
            t = z['tested']
            if t is not None and lo <= t < N and (z['broken'] is None or z['broken'] > t):
                out.append({'kind': 'reach', 'id': zid, 'sym': sym, 'tf': tf, 'side': side, 'near': near, 'far': far,
                            'why': z['why'], 'bar': lab(t), 'inside': z['broken'] is None, 'made': lab(z['move']), **how})
        for L in res['lines']:
            if L['broken'] and L['end'] is not None and lo <= L['end'] < N:
                out.append({'kind': 'line', 'id': f"{sym}|{tf}|{L['sg']}|{lab(L['a'])}", 'sym': sym, 'tf': tf,
                            'dir': 'down' if L['sg'] == 1 else 'up', 'since': lab(L['a']), 'p2': lab(L['b']),
                            'at': _fmt(ZM.line_at(L, L['end']), nd), 'bar': lab(L['end'])})
        if tf in ath_tfs:
            for x in res['ath']:
                if lo <= x['b'] < N:
                    out.append({'kind': 'ath', 'id': f"{sym}|{tf}|{x['k']}|{lab(x['a'])}", 'sym': sym, 'tf': tf,
                                'hi': x['k'] > 0, 'level': _fmt(x['p'], nd), 'since': lab(x['a']), 'bar': lab(x['b'])})
    for x in out:
        x['market'] = market
    return out


def pace_of(b: List, div: int = 1, back: int = 3) -> Optional[tuple]:
    """(a typical candle: ATR 14 of these bars / div, the close now, the close `back` candles ago)."""
    if len(b) <= max(20, back + 1):
        return None
    tr = [max(b[i][2], b[i - 1][4]) - min(b[i][3], b[i - 1][4]) for i in range(len(b) - 14, len(b))]
    return sum(tr) / 14 / div, b[-1][4], b[-1 - back][4]


def ordered(evs: List[Dict], tfs) -> List[Dict]:
    tfo = {tf: i for i, tf in enumerate(reversed(tfs))}
    return sorted(evs, key=lambda x: (ORDER[x['kind']], tfo.get(x['tf'], 99), x['sym']))


def run_alerts(cur: List[Dict], prefs: Optional[Dict], send, path: str, label: str, source: str, tz: str,
               notify: bool = True, write: bool = True, log=print) -> int:
    """New events -> one Telegram message (mutes and quiet hours honoured); the first run only seeds the state."""
    import prefs as P
    import notify as SN
    try:
        with open(path) as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    boot = 'seen' not in st
    new = fresh(cur, st)
    muted = P.muted_set(prefs)
    new = [x for x in new if x['sym'] not in muted]
    st['current'] = cur[:200]
    st['updated'] = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    n = 0
    if new and not boot:
        msg = SN.silenced(message(new, source, tz), P.in_quiet(prefs))
        if notify:
            n = 1 if send([msg]) else 0
        else:
            print(msg)
    if write:
        os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
        with open(path + '.tmp', 'w') as f:
            json.dump(st, f, separators=(',', ':'))
        os.replace(path + '.tmp', path)
    log(f"{label}: {len(cur)} recent event(s), {len(new)} new" + (' - first run: seeded' if boot else f', {n} message(s)'))
    return n


def approaching(sym: str, px: float, zm: Dict, nd: int, tfs, ath_tfs, pace, unit: str = '1H', backw: str = '3 hours',
                near: float = None, market: str = 'fx') -> List[Dict]:
    """'Get ready' events: price within NEAR typical candles of the pace timeframe of a fresh zone, a live trend line or the current
    all-time high / low, AND moving toward it recently: it could get there within one candle."""
    import zonemap as ZM
    near = NEAR if near is None else near
    if not pace or pace[0] <= 0:
        return []
    h, now, before = pace
    falling, rising = now < before, now > before
    out = []
    for tf in tfs:
        if tf not in zm:
            continue
        b, res = zm[tf]
        N = len(b)
        if N < 40:
            continue
        lab = lambda i: b[i][0]                          # noqa: E731
        for z in res['zones']:
            if z['broken'] is not None or z['tested'] is not None:
                continue                                 # fresh zones only: the first touch is the one that counts
            dem = z['dir'] > 0
            gap = (px - z['near']) if dem else (z['near'] - px)
            if 0 < gap <= near * h and (falling if dem else rising):
                out.append({'kind': 'near', 'id': f"{sym}|{tf}|{z['dir']}|{lab(z['base'])}", 'sym': sym, 'tf': tf,
                            'what': 'zone', 'side': 'demand' if dem else 'supply', 'near': _fmt(z['near'], nd),
                            'far': _fmt(z['far'], nd), 'why': z['why'], 'gap': _fmt(gap, nd), 'hours': round(gap / h, 1),
                            'made': lab(z['move']), 'base_n': z.get('base_n', 1), 'move_x': z.get('move_x', 0),
                            'stay': z.get('stay', 0), 'bar': lab(N - 1)})
        for L in res['lines']:
            if L['end'] is not None:
                continue
            v = ZM.line_at(L, N)                         # the line's price on the next candle
            up = L['sg'] == -1                           # an up line sits under price
            gap = (px - v) if up else (v - px)
            if 0 < gap <= near * h and (falling if up else rising):
                out.append({'kind': 'near', 'id': f"{sym}|{tf}|{L['sg']}|{lab(L['a'])}", 'sym': sym, 'tf': tf,
                            'what': 'line', 'dir': 'up' if up else 'down', 'at': _fmt(v, nd), 'since': lab(L['a']),
                            'gap': _fmt(gap, nd), 'hours': round(gap / h, 1), 'bar': lab(N - 1)})
        if tf in ath_tfs:
            for k, x in (res.get('ath_run') or {}).items():
                hi = int(k) > 0
                gap = (x['p'] - px) if hi else (px - x['p'])
                if 0 < gap <= near * h and (rising if hi else falling):
                    out.append({'kind': 'near', 'id': f"{sym}|{tf}|ath{k}|{lab(x['a'])}", 'sym': sym, 'tf': tf,
                                'what': 'ath', 'hi': hi, 'level': _fmt(x['p'], nd), 'since': lab(x['a']),
                                'gap': _fmt(gap, nd), 'hours': round(gap / h, 1), 'bar': lab(N - 1)})
    for x in out:
        x.update(unit=unit, backw=backw, market=market)
    return out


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


OPP = {'demand': 'supply', 'supply': 'demand'}


def _why(x: Dict) -> str:
    """Why the zone qualifies, in the teaching's words (removed an opposing zone / a trend line / made an ATH or ATL)."""
    hi = x['side'] == 'demand'
    parts = []
    for w in x.get('why') or []:
        if w == 'opp':
            parts.append(f"removed an opposing {OPP[x['side']]} zone")
        elif w == 'line':
            parts.append(f"removed the {'down' if hi else 'up'}trend line")
        elif w == 'ath':
            parts.append(f"made a new all-time {'high' if hi else 'low'}")
    return ' and '.join([', '.join(parts[:-1]), parts[-1]] if len(parts) > 1 else parts)


def _recipe(x: Dict) -> str:
    """Basing, explosive move away, stay-away: what the zone is made of."""
    n = int(x.get('base_n') or 1)
    base = f"{n} basing candle{'s' if n > 1 else ''}"
    mx = x.get('move_x') or 0
    away = f'an explosive move away ({mx:.1f}x the zone)' if mx else 'an explosive move away'
    st = int(x.get('stay') or 0)
    stay = 'price stayed away 10+ candles' if st >= 10 else f'price stayed away {st} candles'
    return f'{base}, {away}, {stay}'


def item_card(x: Dict) -> str:
    """One event as a short card, in the way the zones and lines are taught:
        🟢 <b>Euro vs US dollar</b> (EURUSD) · 4H demand reached <code>1.0832 – 1.0850</code>
        <blockquote>● First touch: the zone was fresh
        ● Why it is a zone: 2 basing candles, an explosive move away (2.4x the zone), price stayed away 10+ candles
        ● It qualifies: it removed an opposing supply zone
        ● Broken by a wick past 1.0832</blockquote>"""
    import notify as SN
    tf = TF_WORD.get(x['tf'], x['tf'])
    e = SN.esc
    k = x['kind']
    if k in ('reach', 'zone'):
        dem = x['side'] == 'demand'
        rng = SN.code(f"{x['near']} – {x['far']}")
        why = _why(x)
        if k == 'reach':
            mk = '🟢' if dem else '🔴'
            head = e(f"{tf} {x['side']} reached ") + rng
            lines = ['● First touch: the zone was fresh' + (f" (made {_day(x['made'])})" if x.get('made') else '')]
        else:
            mk = '🟩' if dem else '🟥'
            head = e(f"new {tf} {x['side']} zone ") + rng
            lines = []
        lines.append(f'● Why it is a zone: {_recipe(x)}')
        if why:
            lines.append(f'● It qualifies: it {why}')
        if k == 'reach' and not x.get('inside'):
            lines.append(f"● A wick went past {x['far']}: the zone is broken")
        else:
            lines.append(f"● {'Buyers' if dem else 'Sellers'} defend it; a wick past {x['far']} breaks it")
    elif k == 'near':
        mk = '🟡'
        when = f"about {x['hours']} of a typical {x.get('unit', '1H')} candle away ({x['gap']})"
        if x['what'] == 'zone':
            dem = x['side'] == 'demand'
            head = e(f"heading to the {tf} {x['side']} zone ") + SN.code(f"{x['near']} – {x['far']}")
            lines = [f"● Get ready: {when}, price {'fell' if dem else 'rose'} the last {x.get('backw', '3 hours')}",
                     f"● Fresh zone (made {_day(x['made'])}): the first touch would be here",
                     f'● Why it is a zone: {_recipe(x)}']
            why = _why(x)
            if why:
                lines.append(f'● It qualifies: it {why}')
        elif x['what'] == 'line':
            up = x['dir'] == 'up'
            head = e(f"heading to the {tf} {x['dir']}trend line at ") + SN.code(x['at'])
            lines = [f"● Get ready: {when}, price {'fell' if up else 'rose'} the last {x.get('backw', '3 hours')}",
                     f"● The line from {_day(x['since'])} still stands; a whole candle {'below' if up else 'above'} it breaks it"]
        else:
            hi = x['hi']
            head = e(f"heading to the {tf} all-time {'high' if hi else 'low'} ") + SN.code(x['level'])
            lines = [f"● Get ready: {when}, price {'rose' if hi else 'fell'} the last {x.get('backw', '3 hours')}",
                     f"● Breaking it makes a new all-time {'high' if hi else 'low'} (from {_day(x['since'])})"]
    elif k == 'line':
        up = x['dir'] == 'up'
        mk = '📉' if up else '📈'
        head = e(f"{tf} {x['dir']}trend line broken")
        lines = [f"● A whole candle {'below' if up else 'above'} the line from {_day(x['since'])} (pivot to pivot, {_day(x['p2'])})",
                 f"● {'Buyers' if up else 'Sellers'} lost their trend line at {x['at']}",
                 f"● Next: a {'supply' if up else 'demand'} zone that removed this line qualifies; wait for a new "
                 f"{'lower high' if up else 'higher low'} for the next line"]
    else:
        hi = x['hi']
        mk = '🚀' if hi else '🕳'
        head = e(f"new {tf} all-time {'high' if hi else 'low'} past ") + SN.code(x['level'])
        lines = [f"● Price broke the all-time {'high' if hi else 'low'} from {_day(x['since'])}",
                 f"● Every {'high' if hi else 'low'} price breaks {'above' if hi else 'below'} counts as an all-time {'high' if hi else 'low'}",
                 f"● The {'demand' if hi else 'supply'} zone whose move made it qualifies"]
    return f"{mk} {SN.title(x['sym'], x.get('name', ''), x.get('market', 'fx'))} · {head}\n{SN.block(lines)}"


def item_line(x: Dict) -> str:
    """The card's first line only (compact lists)."""
    return item_card(x).split('\n', 1)[0]


def message(items: List[Dict], source: str = 'Pepperstone', tz: str = '') -> str:
    import notify as SN
    head = f"<b>ZoneMap</b> · {len(items)} new" if len(items) > 1 else '<b>ZoneMap</b>'
    foot = SN.footer(source, None, tz)
    shown = [item_card(x) for x in items]
    total = len(shown)
    while True:
        more = total - len(shown)
        text = '\n\n'.join([head] + shown + ([f'+{more} more'] if more else [])) + '\n' + foot
        if SN.u16(text) <= SN.SAFE or len(shown) <= 1:
            break
        shown = shown[:-1]
    return text if SN.u16(text) <= SN.SAFE else SN._cut(text, SN.SAFE)
