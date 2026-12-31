"""ZoneMap stock alerts (stock_zonemap.py): D1 .. 12M only, yearly bars, events described."""
import os
import sys
import unittest
from collections import OrderedDict
import datetime as dt

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
for p in (PKG, os.path.join(os.path.dirname(PKG), 'fx_scanner', 'fixtures')):
    if p not in sys.path:
        sys.path.insert(0, p)

import synth_fx  # noqa: E402
import zones as Z  # noqa: E402
import stock_zonemap as SZ  # noqa: E402
import zmalerts as ZA  # noqa: E402


def _agg(bars, key):
    g = OrderedDict()
    for b in bars:
        g.setdefault(key(b.d), []).append(b)
    return [Z.Bar(v[0].d, v[0].o, max(x.h for x in v), min(x.l for x in v), v[-1].c) for v in g.values()]


def stock(seed=4):
    h4 = synth_fx.h4_walk(seed, n=16000, start=150.0, vol=0.004)
    d1 = _agg(h4, lambda s: s[:10])
    d1 = [Z.Bar(b.d[:10], b.o, b.h, b.l, b.c) for b in d1]
    wk = lambda s: (dt.date.fromisoformat(s) - dt.timedelta(days=dt.date.fromisoformat(s).weekday())).isoformat()  # noqa: E731
    w1 = _agg(d1, wk)
    mn = [Z.Bar(b.d[:7] + '-01', b.o, b.h, b.l, b.c) for b in _agg(d1, lambda s: s[:7])]
    return d1, w1, mn


class StockZoneMap(unittest.TestCase):
    def test_years_only_closed_and_complete(self):
        mn = [Z.Bar(f'{y}-{m:02d}-01', 1, 2, 0.5, 1.5) for y in (2020, 2021) for m in range(1, 13)]
        mn = [Z.Bar('2019-07-01', 1, 2, .5, 1.5)] + mn + [Z.Bar('2022-01-01', 1, 2, .5, 1.5)]
        self.assertEqual([b.d for b in SZ.to_years(mn)], ['2020-01-01', '2021-01-01'])

    def test_timeframes_and_events(self):
        d1, w1, mn = stock()
        zm = SZ.zonemap_of(d1, w1, mn)
        self.assertTrue(set(zm) <= set(SZ.TFS))
        self.assertIn('D1', zm)
        self.assertNotIn('H1', zm)
        old = dict(SZ.RECENT)
        try:
            SZ.RECENT.update({tf: 10**6 for tf in SZ.RECENT})
            ev = SZ.events('AAPL', d1, w1, mn, 'Apple Inc.')
        finally:
            SZ.RECENT.clear(); SZ.RECENT.update(old)
        self.assertTrue(ev)
        self.assertTrue({x['tf'] for x in ev} <= set(SZ.TFS))
        for x in ev[:40]:
            self.assertEqual(x['market'], 'stock')
            self.assertIn('AAPL', ZA.item_card(x))
        msg = ZA.message(ZA.ordered(ev, SZ.TFS), '', '')
        self.assertNotIn('Pepperstone', msg)
        self.assertLessEqual(len(msg), 4096)


if __name__ == '__main__':
    unittest.main()
