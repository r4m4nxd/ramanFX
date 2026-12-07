"""Weekly COT positioning (owner 2026-12-07): who is long and who is short in the futures of each market the bots
watch, from the CFTC's public Commitments of Traders report (Legacy, futures only; published Fridays 15:30 New York for
the Tuesday before). Writes public/fx/cot.json for the alerts, the bot and the app.

    python tools/cot/cot.py              # fetch the last 3 years per market, write public/fx/cot.json
    python tools/cot/cot.py --list       # print the markets the CFTC rows matched (a check of MARKETS)

Per market (key = our own short name, e.g. EUR, GOLD, NAS100):
    date      the report's Tuesday
    name      the CFTC market name the rows came from (so a wrong match is visible)
    oi        open interest
    comm / spec / small   the three groups: commercials (hedgers), large speculators (funds), small traders:
        net   long - short contracts          chg   change of net against the week before
        i26 / i156   COT index: where net sits in its own range of the last 26 / 156 weeks, 0 (most short) .. 100
                     (most long); None with fewer than half the weeks.
Pure parts (parse_rows, build, index) are tested in tools/cot/tests/test_cot.py. No key needed."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from typing import Dict, List, Optional, Sequence

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, 'public', 'fx', 'cot.json')
API = 'https://publicreporting.cftc.gov/resource/6dca-aqww.json'
WEEKS = 156

# our key -> (text the CFTC market name must contain ('a|b' = either, one request each), regex the name must match, regex it must NOT match)
MARKETS: Dict[str, tuple] = {
    'EUR': ('EURO FX', r'^EURO FX\b', r'XRATE|/'),
    'GBP': ('BRITISH POUND', r'^BRITISH POUND', r'XRATE|/'),
    'JPY': ('JAPANESE YEN', r'^JAPANESE YEN', r'XRATE|/'),
    'AUD': ('AUSTRALIAN DOLLAR', r'^AUSTRALIAN DOLLAR', r'XRATE|/'),
    'CAD': ('CANADIAN DOLLAR', r'^CANADIAN DOLLAR', r'XRATE|/'),
    'CHF': ('SWISS FRANC', r'^SWISS FRANC', r'XRATE|/'),
    'NZD': ('NZ DOLLAR|ZEALAND', r'^(NEW ZEALAND DOLLAR|NZ DOLLAR)', r'XRATE|/'),
    'MXN': ('MEXICAN PESO', r'^MEXICAN PESO', r'XRATE|/'),
    'ZAR': ('AFRICAN RAND', r'^(SOUTH|SO) AFRICAN RAND', r'XRATE|/'),
    'USD': ('USD INDEX|DOLLAR INDEX', r'(USD|U\.S\. DOLLAR|US DOLLAR) INDEX', r'MINI'),
    'GOLD': ('GOLD', r'^GOLD\b', r'MICRO|MINI|E-MINI|KILO|SHANGHAI|100 OZ'),
    'SILVER': ('SILVER', r'^SILVER\b', r'MICRO|MINI|1000'),
    'COPPER': ('COPPER', r'^COPPER', r'MICRO|MINI'),
    'PLATINUM': ('PLATINUM', r'^PLATINUM', r'MICRO|MINI'),
    'PALLADIUM': ('PALLADIUM', r'^PALLADIUM', r'MICRO|MINI'),
    'CRUDE': ('WTI-PHYSICAL|CRUDE OIL, LIGHT SWEET', r'^(WTI-PHYSICAL|CRUDE OIL, LIGHT SWEET)', r'MINI|MICRO|FINANCIAL|ICE|CALENDAR|SPREAD'),
    'BRENT': ('BRENT', r'^BRENT', r'MINI|MICRO|SPREAD|CALENDAR|/'),
    'NATGAS': ('NAT', r'^(NATURAL GAS|NAT GAS NYME|NAT GAS)', r'MINI|MICRO|ICE|PENULT|BASIS|INDEX|FIN|SWING|LD1'),
    'HEATOIL': ('ULSD', r'NY HARBOR ULSD|^#2 HEATING OIL', r'MINI|MICRO|CRACK|SPREAD|/|FIN'),
    'US500': ('S&P 500', r'^E-MINI S&P 500\b|^S&P 500 Consolidated', r'MICRO|ANNUAL|DIVIDEND|SECTOR|ESG|TOTAL|EQUAL|VALUE|GROWTH'),
    'NAS100': ('NASDAQ', r'^(NASDAQ-100 Consolidated|NASDAQ MINI|NASDAQ-100 STOCK INDEX \(MINI\)|E-MINI NASDAQ)', r'MICRO'),
    'US30': ('DJIA', r'^(DJIA x \$5|DJIA Consolidated|DOW JONES INDUSTRIAL AVG)', r'MICRO'),
    'US2000': ('RUSSELL', r'^(RUSSELL E-MINI|E-MINI RUSSELL 2000|RUSSELL 2000 MINI)', r'MICRO|GROWTH|VALUE'),
    'JPN225': ('NIKKEI', r'^NIKKEI', r'MICRO'),
    'BTC': ('BITCOIN', r'^BITCOIN\b', r'MICRO|NANO|ETF|CASH'),
    'ETH': ('ETHER', r'^(ETHER CASH SETTLED|ETHER\b|ETH\b)', r'MICRO|NANO'),
    'CORN': ('CORN', r'^CORN\b', r'MINI'),
    'WHEAT': ('WHEAT', r'^WHEAT-SRW|^WHEAT\b', r'HRW|HRSpring|SPRING|MINI|BLACK SEA'),
    'SOYBEANS': ('SOYBEANS', r'^SOYBEANS\b', r'MINI'),
    'COFFEE': ('COFFEE', r'^COFFEE C\b', r'ROBUSTA'),
    'COCOA': ('COCOA', r'^COCOA\b', r'LONDON'),
    'SUGAR': ('SUGAR', r'^SUGAR NO\. 11', r'16'),
    'COTTON': ('COTTON', r'^COTTON NO\. 2', r'XXX'),
}


def _num(row: Dict, *parts: str) -> Optional[float]:
    """The value of the row's field whose name starts with the first part and holds the others (the report's '..._all' figures; never the 'old' /
    'other' crop-year splits, the changes, the percentages or the trader counts)."""
    for k, v in row.items():
        kl = k.lower()
        if kl.startswith(parts[0]) and all(p in kl for p in parts[1:]) and not any(x in kl for x in ('old', 'other', 'change', 'pct', 'traders', 'spread', 'conc_')):
            try:
                return float(v)
            except (TypeError, ValueError):
                return None
    return None


def parse_rows(rows: Sequence[Dict]) -> List[Dict]:
    """CFTC rows -> [{date, name, oi, comm, spec, small}] (net = long - short), rows without the figures dropped."""
    out = []
    for r in rows:
        date = str(r.get('report_date_as_yyyy_mm_dd') or '')[:10]
        name = str(r.get('market_and_exchange_names') or '')
        f = {'oi': _num(r, 'open_interest'),
             'sl': _num(r, 'noncomm', 'long'), 'ss': _num(r, 'noncomm', 'short'),
             'cl': _num(r, 'comm_positions', 'long'), 'cs': _num(r, 'comm_positions', 'short'),
             'nl': _num(r, 'nonrept', 'long'), 'ns': _num(r, 'nonrept', 'short')}
        if not date or not name or any(v is None for v in f.values()):
            continue
        out.append({'date': date, 'name': name, 'code': str(r.get('cftc_contract_market_code') or ''), 'oi': f['oi'],
                    'comm': f['cl'] - f['cs'], 'spec': f['sl'] - f['ss'], 'small': f['nl'] - f['ns']})
    return out


def pick(key: str, rows: Sequence[Dict]) -> List[Dict]:
    """The rows of our market among the name matches: the names passing MARKETS' regexes, then the one contract (by
    CFTC code) with the largest open interest in the newest week. Oldest first."""
    _, want, bar = MARKETS[key]
    ok = [r for r in rows if re.search(want, r['name'], re.I) and not re.search(bar, r['name'], re.I)]
    if not ok:
        return []
    last = max(r['date'] for r in ok)
    best = max((r for r in ok if r['date'] == last), key=lambda r: r['oi'])
    ident = best['code'] or best['name']
    return sorted((r for r in ok if (r['code'] or r['name']) == ident), key=lambda r: r['date'])


def index(vals: Sequence[float], n: int) -> Optional[int]:
    """COT index of the newest value in its own last n values: 0 = the lowest, 100 = the highest; None when there are
    fewer than half of them or no range."""
    w = list(vals[-n:])
    if len(w) < max(2, n // 2):
        return None
    lo, hi = min(w), max(w)
    return None if hi <= lo else int(round(100.0 * (w[-1] - lo) / (hi - lo)))


def build(key: str, rows: Sequence[Dict]) -> Optional[Dict]:
    """One market's entry of cot.json from its rows (oldest first); None without rows."""
    if not rows:
        return None
    last = rows[-1]
    out = {'date': last['date'], 'name': last['name'], 'oi': int(last['oi']), 'weeks': len(rows)}
    for g in ('comm', 'spec', 'small'):
        v = [r[g] for r in rows]
        out[g] = {'net': int(v[-1]), 'chg': int(v[-1] - v[-2]) if len(v) > 1 else 0, 'i26': index(v, 26), 'i156': index(v, 156)}
    return out


def fetch(text: str, since: str, get=None) -> List[Dict]:
    q = {'$where': f"upper(market_and_exchange_names) like '%{text.upper()}%' AND report_date_as_yyyy_mm_dd > '{since}T00:00:00.000'",
         '$order': 'report_date_as_yyyy_mm_dd DESC', '$limit': '5000'}
    url = API + '?' + urllib.parse.urlencode(q)
    if get is not None:
        return get(url)
    req = urllib.request.Request(url, headers={'User-Agent': 'cot-reader/1.0', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode('utf-8'))


def run(now: Optional[dt.datetime] = None, get=None) -> Dict:
    now = now or dt.datetime.now(dt.timezone.utc)
    since = (now.date() - dt.timedelta(weeks=WEEKS + 2)).isoformat()
    markets, missing = {}, []
    for key, (text, _, _) in MARKETS.items():
        try:
            raw = [r for t in text.split('|') for r in fetch(t, since, get)]
            rows = pick(key, parse_rows(raw))
        except Exception as e:                                   # noqa: BLE001  (one market failing must not lose the rest)
            print(f'{key}: fetch failed: {type(e).__name__} {str(e)[:120]}', file=sys.stderr)
            raw, rows = [], []
        m = build(key, rows)
        if m is None:
            names = sorted({str(r.get('market_and_exchange_names')) for r in raw})[:12]
            keys = sorted(raw[0].keys())[:40] if raw else []
            print(f'{key}: NO MATCH among {len(raw)} rows. names: {names} fields: {keys}', file=sys.stderr)
            missing.append(key)
        else:
            markets[key] = m
            print(f"{key:<9} {m['date']} {m['name'][:60]:<60} weeks {m['weeks']:>3} spec {m['spec']['net']:>9} i156 {m['spec']['i156']}")
    newest = max((m['date'] for m in markets.values()), default='')
    for key in [k for k, m in markets.items() if newest and (dt.date.fromisoformat(newest) - dt.date.fromisoformat(m['date'])).days > 21]:
        print(f"{key}: stale ({markets[key]['date']}, the report is {newest}): left out", file=sys.stderr)
        missing.append(key)
        del markets[key]
    return {'generated': now.strftime('%Y-%m-%dT%H:%M:%SZ'), 'source': 'CFTC Commitments of Traders, Legacy futures only',
            'markets': markets, 'missing': missing}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--out', default=OUT)
    a = ap.parse_args(argv)
    res = run()
    if a.list:
        return 0
    if len(res['markets']) < len(MARKETS) // 2:
        print(f"::error::COT: only {len(res['markets'])} of {len(MARKETS)} markets read; the last file is kept", file=sys.stderr)
        return 1
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out, 'w') as f:
        json.dump(res, f, separators=(',', ':'))
    print('wrote', a.out, len(res['markets']), 'markets; missing:', res['missing'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
