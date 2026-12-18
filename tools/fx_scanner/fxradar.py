"""RamanFX Radar: where every market sits between its nearest buy area and sell area, and what happened after price
reached one. Built only from what the scan already publishes (each instrument's 'mt5' view: the owner's standing zones).

Three time horizons, each with its own pair of areas:
    day    the hourly chart            swing  the 4-hour and daily charts            pos  the weekly and monthly charts
The pair = the buy area price is inside (biggest chart first), else the nearest one below; same for the sell area above.

    public/fx/radar.json       {generated, markets: [{sym, px, nd, cls, group, ftmo, hz: {day|swing|pos: {d, s}}}]}
                               a zone = {tf, p (near edge = entry), x (far edge = stop), t (times tested), st (strong), m (made)}
    public/fx/radar_state.json the scan's memory between runs (last candle, pairs, states)
    public/fx/radar_log.json   the results page: every time price REACHED an area the scan already
                               knew (the pair of the run before, so a zone that broke the same hour is still counted):
                               entry at the near edge, stop at the far edge, target 1 = 1x the risk, target 2 = half way
                               to the opposite area, target 3 = 80% of the way. Checked on closed hourly candles, the
                               stop first inside a candle (the cautious reading); the entry candle counts for the stop only.

Telegram (owner only, the symbols of /watch, swing + pos): one message when price gets close to an area and one when
it enters it. Pure parts: pick, view, state_of, targets, step, changes, message. Never raises into the scan.
"""
from __future__ import annotations

import datetime as dt
import json
import os
from typing import Dict, List, Optional, Sequence, Tuple

import fxcfg as C

OUT = os.path.join(C.OUT_DIR, 'radar.json')
LOG = os.path.join(C.OUT_DIR, 'radar_log.json')
STATE = os.path.join(C.OUT_DIR, 'radar_state.json')
HZ = {'day': ('H1',), 'swing': ('H4', 'D1'), 'pos': ('W1', 'MN')}
RANK = {'H1': 0, 'H4': 1, 'D1': 2, 'W1': 3, 'MN': 4}
NEAR, FAR = 0.2, 0.8                    # the middle band: between 20% and 80% of the way from the buy area to the sell area
MAX_BARS = {'day': 120, 'swing': 720, 'pos': 2880}     # hourly candles a setup stays open (5 days / 6 weeks / 6 months)
KEEP_CLOSED = 1200
ALERT_HZ = ('swing', 'pos')
HZ_WORD = {'day': 'day trade', 'swing': 'swing', 'pos': 'long swing'}


def _gap(z: Dict, px: float) -> float:
    """Distance from price to the near edge; 0 or less = price is inside the area."""
    return (px - z['proximal']) if z['side'] == 'demand' else (z['proximal'] - px)


def pick(zs: Sequence[Dict], px: float, tfs: Sequence[str], side: str) -> Optional[Dict]:
    c = [z for z in zs if z.get('tf') in tfs and z.get('side') == side]
    inside = [z for z in c if _gap(z, px) <= 0]
    if inside:
        return max(inside, key=lambda z: RANK.get(z['tf'], 0))
    return min(c, key=lambda z: _gap(z, px)) if c else None


def _z(z: Optional[Dict]) -> Optional[Dict]:
    if z is None:
        return None
    return {'tf': z['tf'], 'p': z['proximal'], 'x': z['distal'], 't': int(z.get('touches') or 0), 'st': int(z.get('strong') or 0),
            'm': z.get('base_start') or ''}


def view(x: Dict, ftmo: bool = False) -> Optional[Dict]:
    """One market of radar.json from its detail-shard entry; None when it has no price or no owner zones."""
    px, zs = x.get('price'), ((x.get('mt5') or {}).get('zones') or [])
    if not px or not zs:
        return None
    hz = {}
    for h, tfs in HZ.items():
        d, s = _z(pick(zs, px, tfs, 'demand')), _z(pick(zs, px, tfs, 'supply'))
        if d or s:
            hz[h] = {'d': d, 's': s}
    if not hz:
        return None
    return {'sym': x.get('sym'), 'px': px, 'nd': int(x.get('digits') or 5), 'cls': x.get('cls') or '', 'group': x.get('group') or '',
            'ftmo': bool(ftmo), 'at': x.get('date') or '', 'hz': hz}


def state_of(px: float, d: Optional[Dict], s: Optional[Dict]) -> str:
    """'id' inside the buy area, 'is' inside the sell area, 'nd' / 'ns' close to one, 'fv' the middle (no setup),
    'mix' the two areas overlap, 'open' nothing on the other side and not close."""
    ind, ins = bool(d) and px <= d['p'], bool(s) and px >= s['p']
    if ind and ins:
        return 'mix'
    if ind:
        return 'id'
    if ins:
        return 'is'
    if d and s:
        g = s['p'] - d['p']
        if g <= 0:
            return 'mix'
        pos = (px - d['p']) / g
        return 'nd' if pos < NEAR else 'ns' if pos > FAR else 'fv'
    if d:
        return 'nd' if px - d['p'] <= abs(d['p'] - d['x']) else 'open'
    if s:
        return 'ns' if s['p'] - px <= abs(s['p'] - s['x']) else 'open'
    return 'open'


def targets(side: str, z: Dict, opp: Optional[Dict]) -> List[Optional[float]]:
    """[target 1, 2, 3] of a trade from `z` towards `opp` (2 and 3 need the opposite area and room to it)."""
    k = 1 if side == 'demand' else -1
    r = abs(z['p'] - z['x'])
    t1 = z['p'] + k * r
    g = (opp['p'] - z['p']) * k if opp else 0
    if g <= 0:
        return [t1, None, None]
    return [t1, z['p'] + k * 0.5 * g, z['p'] + k * FAR * g]


# ---------------------------------------------------------------------------------------------------------------------
# results: what happened after price reached an area

def _tid(sym: str, h: str, side: str, z: Dict) -> str:
    return f"{sym}|{h}|{side[0].upper()}|{z['tf']}|{z['m']}"


def _touch(side: str, bar: Sequence, level: float) -> bool:
    return bar[3] <= level if side == 'demand' else bar[2] >= level


def _beyond(side: str, bar: Sequence, level: float) -> bool:
    """A target on the way out of the area: the high for a buy, the low for a sell."""
    return bar[2] >= level if side == 'demand' else bar[3] <= level


def step(tr: Dict, bar: Sequence, entry_bar: bool = False) -> Dict:
    """One closed hourly candle on an open setup. Stop first (cautious), then the targets; r = 'stop' | 'target' | 'time'."""
    side = tr['side']
    tr['n'] = tr.get('n', 0) + 1
    if _touch(side, bar, tr['x']):
        return {**tr, 'r': 'stop', 'c': bar[0]}
    if not entry_bar:
        for i, t in enumerate(tr['t']):                   # in order: target 2 only counts after target 1
            if t is None or (i + 1 > tr['hit'] and not _beyond(side, bar, t)):
                break
            tr['hit'] = max(tr['hit'], i + 1)
        last = max((i + 1 for i, t in enumerate(tr['t']) if t is not None), default=1)
        if tr['hit'] >= last:
            return {**tr, 'r': 'target', 'c': bar[0]}
    if tr['n'] >= MAX_BARS.get(tr['hz'], 720):
        return {**tr, 'r': 'time', 'c': bar[0]}
    return tr


def advance(st: Dict, sym: str, bars: Sequence[Sequence], nd: int) -> None:
    """New closed hourly candles of one market: move its open setups, then open the ones price reached (the pairs the
    run before knew)."""
    last = (st.setdefault('last', {})).get(sym)
    new = [b for b in bars if last is None or b[0] > last]
    if not bars:
        return
    st['last'][sym] = bars[-1][0]
    if last is None:                                        # first sight of the market: only remember where we are
        return
    seen = st.setdefault('ids', {})
    pairs = (st.get('pairs') or {}).get(sym) or {}
    still = []
    for tr in st.get('open') or []:
        if tr['sym'] == sym:
            for b in new:
                tr = step(tr, b)
                if tr.get('r'):
                    break
        (st.setdefault('closed', []) if tr.get('r') else still).append(tr)
    st['open'] = still
    for h, pr in pairs.items():
        for side, key, okey in (('demand', 'd', 's'), ('supply', 's', 'd')):
            z, opp = pr.get(key), pr.get(okey)
            if not z:
                continue
            tid = _tid(sym, h, side, z)
            if tid in seen:
                continue
            for i, b in enumerate(new):
                if not _touch(side, b, z['p']):
                    continue
                seen[tid] = b[0]
                tr = {'id': tid, 'sym': sym, 'hz': h, 'side': side, 'tf': z['tf'], 'e': z['p'], 'x': z['x'], 'fresh': int(z['t'] == 0),
                      'st': z['st'], 't': [None if t is None else round(t, nd) for t in targets(side, z, opp)], 'hit': 0, 'o': b[0], 'n': 0}
                tr = step(tr, b, entry_bar=True)
                for b2 in new[i + 1:]:
                    if tr.get('r'):
                        break
                    tr = step(tr, b2)
                (st.setdefault('closed', []) if tr.get('r') else st.setdefault('open', [])).append(tr)
                break


def summary(closed: Sequence[Dict]) -> Dict:
    """{hz: {n, t1, t2, t3, stop}}: how many setups reached each target before the stop."""
    out = {}
    for h in HZ:
        c = [t for t in closed if t['hz'] == h and t.get('r') in ('stop', 'target')]
        out[h] = {'n': len(c), 't1': sum(t['hit'] >= 1 for t in c), 't2': sum(t['hit'] >= 2 for t in c),
                  't3': sum(t['hit'] >= 3 for t in c), 'stop': sum(t['hit'] == 0 for t in c)}
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Telegram: close to an area / inside it (the /watch symbols)

def changes(markets: Sequence[Dict], before: Dict[str, str], watch: Sequence[str]) -> Tuple[List[Dict], Dict[str, str]]:
    """(the alerts of this run, the new states). An alert = the state moved INTO 'near' or 'inside' on a watched symbol
    (from the middle, or from near to inside); the first sight of a market only seeds."""
    now, out = {}, []
    w = set(watch)
    for m in markets:
        for h, pr in m['hz'].items():
            k = f"{m['sym']}|{h}"
            s = now[k] = state_of(m['px'], pr.get('d'), pr.get('s'))
            p = before.get(k)
            if p is None or s == p or m['sym'] not in w or h not in ALERT_HZ or s not in ('id', 'is', 'nd', 'ns'):
                continue
            if s in ('nd', 'ns') and p in ('id', 'is'):       # walking back out of the area is not news
                continue
            side = 'demand' if s in ('id', 'nd') else 'supply'
            z, opp = (pr.get('d'), pr.get('s')) if side == 'demand' else (pr.get('s'), pr.get('d'))
            out.append({'sym': m['sym'], 'hz': h, 'side': side, 'inside': s in ('id', 'is'), 'z': z, 'opp': opp, 'px': m['px'], 'nd': m['nd']})
    return out, now


def card(a: Dict, names: Optional[Dict[str, str]] = None) -> str:
    import notify as SN
    nd, z, buy = a['nd'], a['z'], a['side'] == 'demand'
    f = lambda v: SN.code(f'{v:,.{nd}f}')  # noqa: E731
    lo, hi = sorted((z['p'], z['x']))
    t = targets(a['side'], z, a['opp'])
    what = 'entered' if a['inside'] else 'is close to'
    lines = [f"{'▲' if buy else '▼'} Price {f(a['px'])} {what} the {SN.esc(SN.tf_word(z['tf']))} {SN.area(a['side'])} "
             f"{SN.code(f'{lo:,.{nd}f}–{hi:,.{nd}f}')}",
             f"● {'Buy' if buy else 'Sell'} edge {f(z['p'])} · exit if wrong {f(z['x'])}",
             '● Targets ' + ' · '.join(f(x) for x in t if x is not None),
             f"● {'First visit' if z['t'] == 0 else 'Tested ' + str(z['t']) + ' time' + ('s' if z['t'] != 1 else '') + ' before'}"
             f" · {HZ_WORD[a['hz']]}",
             '● Do your own checks before any trade']
    alt = (names or {}).get(a['sym']) or ''
    return SN.title(a['sym'], alt=alt if alt != a['sym'] else '') + '\n' + SN.block(lines)


def message(alerts: Sequence[Dict], names: Optional[Dict[str, str]] = None, cards: int = 4):
    import notify as SN
    its = sorted(alerts, key=lambda a: (not a['inside'], -RANK.get(a['z']['tf'], 0), a['sym']))
    rest = [f"{SN.esc(a['sym'])} · {'inside' if a['inside'] else 'close to'} the {SN.esc(SN.tf_word(a['z']['tf']))} {SN.area(a['side'])}"
            for a in its[cards:]]
    return SN.compose(['<b>Radar</b>'], [card(a, names) for a in its[:cards]], rest, None, cap=30, foot=SN.footer('Pepperstone'))


# ---------------------------------------------------------------------------------------------------------------------

def _load(path: str) -> Dict:
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _save(path: str, js: Dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + '.tmp', 'w') as f:
        json.dump(js, f, separators=(',', ':'))
    os.replace(path + '.tmp', path)


def build(shards: Dict[str, Dict], ftmo: Sequence[str] = ()) -> List[Dict]:
    fm, out = set(ftmo), []
    for js in shards.values():
        for sym, x in (js.get('instruments') or {}).items():
            m = view({**x, 'sym': x.get('sym') or sym}, sym in fm)
            if m:
                out.append(m)
    return sorted(out, key=lambda m: m['sym'])


def run(shards: Dict[str, Dict], prefs: Optional[Dict], send, notify: bool = True, write: bool = True, log=print,
        out: str = OUT, log_path: str = LOG, state_path: str = STATE, now: Optional[dt.datetime] = None) -> int:
    """After the scan wrote its shards (a partial scan passes only its own: the other markets keep their last entry)."""
    try:
        import fxfresh as FR
        import prefs as P
        import notify as SN
        now = now or dt.datetime.now(dt.timezone.utc)
        names = FR.ftmo()
        fresh = build(shards, names)
        got = {m['sym'] for m in fresh}
        markets = sorted(fresh + [m for m in (_load(out).get('markets') or []) if m.get('sym') not in got], key=lambda m: m['sym'])
        st = {**_load(state_path), **{k: v for k, v in _load(log_path).items() if k in ('open', 'closed', 'since')}}
        boot = 'states' not in st
        for js in shards.values():
            for sym, x in (js.get('instruments') or {}).items():
                if sym in got:
                    advance(st, sym, (x.get('bars') or {}).get('H1') or [], int(x.get('digits') or 5))
        st.setdefault('pairs', {}).update({m['sym']: m['hz'] for m in fresh})
        alerts, states = changes(fresh, st.get('states') or {}, P.watch_syms(prefs))
        st['states'] = {**(st.get('states') or {}), **states}
        muted = P.muted_set(prefs)
        alerts = [a for a in alerts if a['sym'] not in muted]
        n = 0
        if alerts and not boot:
            msg = SN.kept(message(alerts, names))
            if P.in_quiet(prefs):
                msg = SN.silenced(msg, True)
            if notify:
                n = 1 if send([msg]) else 0
            else:
                print(msg)
        st['closed'] = (st.get('closed') or [])[-KEEP_CLOSED:]
        keep = {t['id'] for t in (st.get('open') or []) + st['closed']}
        live = {_tid(m['sym'], h, side, pr[k]) for m in markets for h, pr in m['hz'].items()
                for side, k in (('demand', 'd'), ('supply', 's')) if pr.get(k)}
        st['ids'] = {k: v for k, v in (st.get('ids') or {}).items() if k in keep or k in live}
        st['summary'] = summary(st['closed'])
        st['since'] = st.get('since') or now.strftime('%Y-%m-%d')
        st['updated'] = now.strftime('%Y-%m-%dT%H:%M:%SZ')
        if write:
            _save(out, {'version': 1, 'generated': st['updated'], 'markets': markets})
            pub = ('open', 'closed', 'summary', 'since', 'updated')
            _save(log_path, {k: st.get(k) for k in pub})
            _save(state_path, {k: v for k, v in st.items() if k not in pub})
        log(f"radar: {len(markets)} markets, {len(st.get('open') or [])} open setup(s), {len(st['closed'])} finished, "
            f"{len(alerts)} alert(s)" + (' - first run: seeded' if boot else f', {n} message(s)'))
        return n
    except Exception as e:  # noqa: BLE001
        log(f'radar: skipped ({type(e).__name__}: {str(e)[:160]})')
        return 0
