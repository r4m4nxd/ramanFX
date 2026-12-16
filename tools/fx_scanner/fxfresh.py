"""New areas to trade from (owner, FTMO account; rule of 2026-12-02: Kevin's confirmation on Raja's rules). A NEW buy /
sell area on the 15-minute, hourly, 4-hour, daily, weekly or monthly chart is sent only when ALL of these hold:
    Zones are the owner's (ownerzones.py: the whole pause before the move, known when the move closes, broken by a wick).
    1. price first TAPPED a bigger area of the same side (gate: it overlaps a standing higher-timeframe zone, TAP_TFS),
       and is not inside a bigger area of the other side;
    2. a STRONG move away (1-4 candles in a row, big bodies, small wicks) closed beyond the trend line against it
       (linechart.py: the owner's line-chart trend line);
    3. that move removed at least one opposite area by a candle close;
    4. it is an ORIGINAL area (no older area of its own side behind it), not an inheritance one.
One Telegram message per run with every new one, the markets of the owner's FTMO list only (ftmo.json), owner only,
mutes and quiet hours honoured.

    hourly scan (fxscan.py)      H1 .. MN from the rows the scan already built      state public/fx/fresh.json
    15-minute job (realign.yml)  M15 bars from the Pepperstone feed, 1 request each  state public/fx/fresh15.json

    python tools/fx_scanner/fxfresh.py --m15             run the 15-minute pass (sends; saves the state)
    python tools/fx_scanner/fxfresh.py --m15 --dry-run   print the would-be message, send / write nothing

The first run of each pass only seeds its state. Never raises into the scan. Pure parts: found, card, message.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
from typing import Dict, List, Optional, Sequence

HERE = os.path.dirname(os.path.abspath(__file__))
STOCK = os.path.join(os.path.dirname(HERE), 'stock_scanner')
for _p in (HERE, STOCK):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import fxcfg as C  # noqa: E402
import zones as Z  # noqa: E402

STATE = os.path.join(C.OUT_DIR, 'fresh.json')
STATE15 = os.path.join(C.OUT_DIR, 'fresh15.json')
TFS = ('H1', 'H4', 'D1', 'W1', 'MN')
EXT = 3                                # candles after the departure that still belong to the move away
NEW = {'M15': 4, 'H1': 2}              # new = it became true on the newest closed bar (15m / 1h: a missed run is caught up)
KEEP_DAYS = {'M15': 3, 'H1': 7, 'H4': 21, 'D1': 45, 'W1': 90, 'MN': 200}
RANK = {'MN': 0, 'W1': 1, 'D1': 2, 'H4': 3, 'H1': 4, 'M15': 5}
M15_BARS = 400
M15_BUDGET_S = float(os.environ.get('FX_FRESH_BUDGET_S') or 200)


def ftmo() -> Dict[str, str]:
    try:
        with open(os.path.join(HERE, 'ftmo.json')) as f:
            return json.load(f).get('symbols') or {}
    except (OSError, ValueError):
        return {}


def found(sym: str, S: Z.Series, zones: Sequence[Z.Zone], tf: str, nd: int, price: float) -> List[Dict]:
    """The new arrival areas of one timeframe (owner 2026-11-25: BOTH conditions, nothing else): the move away closed
    beyond the trend line against it (the line-chart rule, linechart.py) AND removed at least one opposite area by a
    candle close, and it became true on the newest closed bars."""
    import linechart as LC
    lim = NEW.get(tf, 1) + EXT + 1
    out = []
    for z in zones:
        if z.removed or z.leg_bar > lim:
            continue
        a = LC.arrival(S, tf, zones, z)
        if a is None or not a['original'] or a['known'] < 1 or a['known'] > NEW.get(tf, 1):
            continue
        out.append({'id': f'{sym}|{z.zid}', 'sym': sym, 'tf': tf, 'dir': z.dir, 'lo': round(z.lo, nd), 'hi': round(z.hi, nd),
                    'price': round(price, nd), 'digits': nd, 'broke': True, 'removed': a['n'], 'candles': a['candles'], 'made': z.made})
    return out


# Kevin's pairs (entry chart -> the higher chart whose zone must be tapped first: 15m-H4, H1-D, H4-W, D-M) and every
# bigger chart above it (the owner pairs a monthly demand with the 4-hour line, a weekly demand with the daily line)
TAP_TFS = {'M15': ('H4', 'D1', 'W1', 'MN'), 'H1': ('D1', 'W1', 'MN'), 'H4': ('W1', 'MN', '3M'), 'D1': ('W1', 'MN', '3M'),
           'W1': ('MN', '3M'), 'MN': ('3M',)}
HTF_RANK = {'3M': 0, 'MN': 1, 'W1': 2, 'D1': 3, 'H4': 4}


def gate(x: Dict, htf: Sequence[Dict]) -> Optional[Dict]:
    """Owner 2026-12-02 (Kevin's confirmation rule on Raja's): the new area counts only when price first TAPPED a bigger
    area of the same side: it overlaps a standing higher-timeframe zone (htf: [{'tf', 'side', 'lo', 'hi'}], TAP_TFS).
    Never inside a bigger area of the other side (no buying in higher-timeframe supply). Else None."""
    side = 'demand' if x['dir'] > 0 else 'supply'
    ok = [z for z in htf if z.get('tf') in TAP_TFS.get(x['tf'], ()) and x['lo'] <= z['hi'] and x['hi'] >= z['lo']]
    if any(z['side'] != side for z in ok):
        return None
    ok = sorted(ok, key=lambda z: HTF_RANK.get(z['tf'], 9))
    if not ok:
        return None
    z = ok[0]
    return {**x, 'why': 'tap', 'htf_tf': z['tf'], 'htf_lo': z['lo'], 'htf_hi': z['hi']}


def htf_of_rows(an) -> List[Dict]:
    """The standing zones (the owner's: ownerzones.detect) of every timeframe of a scan analysis, for gate()."""
    import ownerzones as OZ
    out = []
    for tf, r in (getattr(an, 'rows', None) or {}).items():
        if r is None or not getattr(r, 'ok', False):
            continue
        out += [{'tf': tf, 'side': 'demand' if z.dir > 0 else 'supply', 'lo': z.lo, 'hi': z.hi} for z in OZ.detect(r.S) if not z.removed]
    return out


def htf_published(out_dir: str = C.OUT_DIR) -> Dict[str, List[Dict]]:
    """{sym: the standing zones the hourly scan published} (public/fx/d/*.json, each instrument's 'mt5' view): the
    15-minute pass has no higher-timeframe candles of its own."""
    out: Dict[str, List[Dict]] = {}
    d = os.path.join(out_dir, 'd')
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return out
    for n in names:
        if not n.endswith('.json'):
            continue
        for sym, x in (_load(os.path.join(d, n)).get('instruments') or {}).items():
            zs = ((x or {}).get('mt5') or {}).get('zones') or []
            out[sym] = [{'tf': z['tf'], 'side': z['side'], 'lo': min(z['proximal'], z['distal']), 'hi': max(z['proximal'], z['distal'])} for z in zs]
    return out


def _f(v, nd: int) -> str:
    return f'{v:,.{nd}f}'


def card(x: Dict, names: Optional[Dict[str, str]] = None, ctx: Optional[Dict] = None, now: Optional[dt.datetime] = None) -> str:
    """<b>Euro vs US dollar</b> (EURUSD) · new 15-minute buy area
    <blockquote>▲ Area <code>1.09520–1.09610</code> · price now <code>1.09890</code>
    ● A candle closed above the 15-minute downtrend line
    ● It removed 2 sell areas on the way up
    ● Next: wait for the price to come back to it, then do your checks</blockquote>"""
    import notify as SN
    d, nd, tf = x['dir'], x.get('digits', 5), x['tf']
    side, opp = ('demand', 'supply') if d > 0 else ('supply', 'demand')
    alt = (names or {}).get(x['sym']) or ''
    lines = [f"{'▲' if d > 0 else '▼'} Area {SN.code(_f(x['lo'], nd) + '–' + _f(x['hi'], nd))} · price now {SN.code(_f(x['price'], nd))}"]
    n = int(x.get('removed') or 0)
    k = int(x.get('candles') or 1)
    if x.get('why') == 'tap':
        rng = SN.code(_f(x['htf_lo'], nd) + '–' + _f(x['htf_hi'], nd))
        lines.append(f"● Price first tapped the {SN.esc(SN.tf_word(x['htf_tf']))} {SN.area(side)} {rng}")
    lines.append(f"● A strong move ({k} candle{'s' if k != 1 else ''}) closed {'above' if d > 0 else 'below'} the {SN.esc(SN.tf_word(tf))} "
                 f"{'downtrend' if d > 0 else 'uptrend'} line")
    lines.append(f"● It removed {n} {SN.area(opp, n)} on the way {'up' if d > 0 else 'down'}")
    lines.append(f"● Original area: no older {SN.area(side)} behind it")
    nw = SN.news_warning(x['sym'])                        # a high- or medium-impact event within the hour
    if nw:
        lines.append(SN.esc(nw))
    import fxbias as FB                                   # the bigger picture: futures positioning + the month's usual direction
    for t in FB.lines(x['sym'], d, ctx, now):
        lines.append('◦ ' + SN.esc(t))
    lines.append('● Next: wait for the price to come back to it, then do your checks')
    return (f"{SN.title(x['sym'], alt=alt if alt != x['sym'] else '')} · new {SN.esc(SN.tf_word(tf))} {SN.area(side)}\n"
            + SN.block(lines))


def sort_items(items: Sequence[Dict]) -> List[Dict]:
    return sorted(items, key=lambda x: (RANK.get(x['tf'], 9), -int(x.get('removed') or 0), not x.get('broke'), x['sym']))


def message(items: Sequence[Dict], names: Optional[Dict[str, str]] = None, now: Optional[dt.datetime] = None, cards: int = 4):
    """Every new area of the run in one message: up to `cards` cards (biggest timeframe first), the rest one line each."""
    import notify as SN
    import arrival_alerts as AA
    now = now or dt.datetime.now(dt.timezone.utc)
    its = sort_items(items)
    shown, rest = its[:cards], its[cards:]
    head = ['<b>New areas to trade from</b>'] if len(its) > 1 else []
    detail = [f"{SN.esc(i['sym'])} · {SN.esc(SN.tf_word(i['tf']))} {SN.area('demand' if i['dir'] > 0 else 'supply')} "
              f"{_f(i['lo'], i.get('digits', 5))}–{_f(i['hi'], i.get('digits', 5))}" for i in rest]
    when = SN.local_time(now.strftime('%Y-%m-%dT%H:%M:%S'), SN.CLOCK)
    import fxbias as FB
    ctx = FB.load()
    if not SN.NEWS:                                       # the 15-minute job: this run has not loaded the calendar yet
        SN.NEWS = SN.load_news('fx')
    return SN.compose(head, [card(i, names, ctx, now) for i in shown], detail, AA.buttons([i['sym'] for i in shown]),
                      cap=30, foot=SN.footer('Pepperstone', when))


def _load(path: str) -> Dict:
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _save(path: str, st: Dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + '.tmp', 'w') as f:
        json.dump(st, f, separators=(',', ':'))
    os.replace(path + '.tmp', path)


def _prune(seen: Dict[str, str], now: dt.datetime) -> Dict[str, str]:
    out = {}
    for k, t in seen.items():
        tf = k.split('|', 1)[-1].split(':', 1)[0]
        if t >= (now - dt.timedelta(days=KEEP_DAYS.get(tf, 30))).isoformat():
            out[k] = t
    return out


def deliver(items: List[Dict], path: str, prefs: Optional[Dict], send, notify: bool, write: bool, what: str, log=print,
            now: Optional[dt.datetime] = None) -> int:
    """Dedupe against the state, send the new ones in one message, save. Returns the messages sent."""
    import prefs as P
    import notify as SN
    now = now or dt.datetime.now(dt.timezone.utc)
    st = _load(path)
    boot = 'seen' not in st
    seen = st.setdefault('seen', {})
    muted = P.muted_set(prefs)
    new = [x for x in items if x['id'] not in seen]
    todo = [x for x in new if x['sym'] not in muted]
    n = 0
    ok = True
    if todo and not boot:
        msg = SN.kept(message(todo, ftmo(), now))          # the owner's own FTMO alerts: sent in every focus mode
        if P.in_quiet(prefs):
            msg = SN.silenced(msg, True)
        if notify:
            ok = bool(send([msg]))
            n = 1 if ok else 0
        else:
            print(msg)
    if ok or not os.environ.get('TELEGRAM_BOT_TOKEN'):       # not delivered: offered again next run
        for x in new:
            seen[x['id']] = now.isoformat()
    st['seen'] = _prune(seen, now)
    st['last'] = sort_items(todo)[:40] if todo else st.get('last') or []
    st['updated'] = now.strftime('%Y-%m-%dT%H:%M:%SZ')
    if write:
        _save(path, st)
    log(f"fresh areas ({what}): {len(items)} current, {len(new)} new" + (' - first run: seeded' if boot else f', {n} message(s)'))
    return n


def run(res: Dict, prefs: Optional[Dict], send, notify: bool = True, write: bool = True, log=print, path: str = STATE,
        now: Optional[dt.datetime] = None) -> int:
    """The hourly pass: H1 .. MN on the scan's own rows."""
    try:
        import ownerzones as OZ
        want = ftmo()
        items: List[Dict] = []
        raw = 0
        for sym, an in (res.get('analyses') or {}).items():
            if sym not in want:
                continue
            htf = htf_of_rows(an)
            for tf in TFS:
                try:
                    r = an.rows.get(tf)
                    if r is not None and getattr(r, 'ok', False):
                        for x in found(sym, r.S, OZ.detect(r.S), tf, an.nd, an.price):
                            raw += 1
                            g = gate(x, htf)
                            if g is not None:
                                items.append(g)
                except Exception as e:  # noqa: BLE001
                    log(f'fresh areas: {sym} {tf} skipped ({type(e).__name__})')
        log(f'fresh areas (H1-MN): {raw} arrival(s) now, {len(items)} after a tap of a bigger area')
        return deliver(items, path, prefs, send, notify, write, 'H1-MN', log, now)
    except Exception as e:  # noqa: BLE001
        log(f'fresh areas: skipped ({type(e).__name__}: {str(e)[:120]})')
        return 0


def digits_map(out_dir: str = C.OUT_DIR) -> Dict[str, int]:
    m = _load(os.path.join(out_dir, 'latest.json')).get('map') or []
    return {x['sym']: int(x.get('digits', 5)) for x in m if isinstance(x, dict) and x.get('sym')}


def guess_digits(px: float) -> int:
    return 5 if px < 10 else (3 if px < 1000 else 2)


def scan_m15(bars_of, syms: Sequence[str], digits: Dict[str, int], log=print, budget_s: float = M15_BUDGET_S) -> List[Dict]:
    """The 15-minute pass over `syms` (pure apart from bars_of and the clock)."""
    import arrival as A
    import ownerzones as OZ
    t0, items, skipped, errors = time.time(), [], [], 0
    for sym in syms:
        if time.time() - t0 > budget_s:
            log(f'fresh areas (15m): time budget spent, {len(syms) - syms.index(sym)} market(s) next run')
            break
        try:
            bars = bars_of(sym)
        except KeyError:
            skipped.append(sym)
            continue
        except Exception as e:  # noqa: BLE001
            errors += 1
            if errors <= 3:
                log(f'fresh areas (15m): {sym} bars unavailable ({type(e).__name__}: {str(e)[:60]})')
            if errors >= 8:
                log('fresh areas (15m): feed is failing, stopping this run')
                break
            continue
        if len(bars) < 60:
            continue
        S = A.series_of(bars, 'M15')
        zones = OZ.detect(S)
        items += found(sym, S, zones, 'M15', digits.get(sym) or guess_digits(bars[-1].c), bars[-1].c)
    if skipped:
        log(f"fresh areas (15m): no 15-minute bars for {', '.join(skipped)}")
    return items


def main(argv=None, bars_of=None, send=None, prefs=None, log=print) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--m15', action='store_true', help='the 15-minute pass')
    ap.add_argument('--dry-run', action='store_true', help='print the would-be message; send and write nothing')
    a = ap.parse_args(argv)
    if not a.m15:
        ap.error('only --m15 runs on its own (H1 .. MN run inside fxscan.py)')
    try:
        if bars_of is None:
            import sources.ctrader_feed as CTF
            if not CTF.enabled():
                log('fresh areas (15m): the Pepperstone feed is not configured, nothing to do')
                return 0

            def bars_of(sym: str):
                return CTF.recent(sym, 'M15', M15_BARS)
        items = scan_m15(bars_of, list(ftmo()), digits_map(), log)
        htf = htf_published()
        raw = len(items)
        items = [g for g in (gate(x, htf.get(x['sym']) or []) for x in items) if g is not None]
        log(f'fresh areas (15m): {raw} arrival(s) now, {len(items)} after a tap of a bigger area')
        if send is None:
            import fxnotify as N
            send = N.send
        if prefs is None and not a.dry_run:
            import prefs as P
            prefs = P.fetch(log=log)
        deliver(items, STATE15, prefs, send, not a.dry_run, not a.dry_run, '15m', log)
    except Exception as e:  # noqa: BLE001  (never fails the realignment job)
        log(f'fresh areas (15m): skipped ({type(e).__name__}: {str(e)[:120]})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
