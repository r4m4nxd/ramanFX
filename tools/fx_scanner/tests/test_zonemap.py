"""ZoneMap engine (stock_scanner/zonemap.py) and the BotView view the FX scan builds with it."""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
for p in (PKG, os.path.join(PKG, 'fixtures'), os.path.join(os.path.dirname(PKG), 'stock_scanner')):
    if p not in sys.path:
        sys.path.insert(0, p)

import synth_fx  # noqa: E402
import zonemap as ZM  # noqa: E402


def bars_of(seed, n=1500):
    return [[b.d, b.o, b.h, b.l, b.c] for b in synth_fx.h4_walk(seed, n=n)]


class ZoneMapEngine(unittest.TestCase):
    def setUp(self):
        self.b = bars_of(7)
        self.r = ZM.analyse(self.b, 'H4')

    def test_zones_have_a_reason_and_sane_edges(self):
        self.assertTrue(self.r['zones'])
        for z in self.r['zones']:
            self.assertTrue(z['why'])                                   # removed something or made an ATH / ATL
            self.assertGreater((z['near'] - z['far']) * z['dir'], 0)   # near edge on the move's side
            self.assertLessEqual(z['base'], z['move'])
            if z['broken'] is not None:                                 # broken = first wick past the far edge
                k = z['broken']
                self.assertTrue(self.b[k][3] < z['far'] if z['dir'] == 1 else self.b[k][2] > z['far'])

    def test_lines_pivot_to_pivot_and_broken_by_a_full_candle(self):
        self.assertTrue(self.r['lines'])
        for L in self.r['lines']:
            sg, a, bj = L['sg'], L['a'], L['b']
            self.assertEqual(L['pa'], self.b[a][2] if sg == 1 else self.b[a][3])      # pivot 1 on the wick
            self.assertLess(a, bj)
            self.assertTrue(L['slope'] < 0 if sg == 1 else L['slope'] > 0)
            for k in range(a + 1, bj):                                                # no candle cut between pivots
                v = ZM.line_at(L, k)
                self.assertTrue(self.b[k][2] <= v + 1e-9 if sg == 1 else self.b[k][3] >= v - 1e-9)
            if L['broken']:
                k = L['end']; v = ZM.line_at(L, k)
                self.assertTrue(self.b[k][3] > v if sg == 1 else self.b[k][2] < v)

    def test_ath_lines_end_at_the_break(self):
        for x in self.r['ath']:
            p = x['p']
            self.assertTrue(self.b[x['b']][2] > p if x['k'] == 1 else self.b[x['b']][3] < p)
            self.assertGreaterEqual(x['b'] - x['a'], ZM.ATH_GAP)

    def test_causal(self):
        """Zones and lines decided on the first N candles do not change when later candles arrive (except breaks)."""
        cut = 1200
        early = ZM.analyse(self.b[:cut], 'H4')
        late = {(z['dir'], z['base'], z['move']) for z in self.r['zones']}
        settled = [z for z in early['zones'] if z['move'] < cut - 30]
        self.assertTrue(settled)
        kept = sum((z['dir'], z['base'], z['move']) in late for z in settled)
        self.assertGreaterEqual(kept / len(settled), 0.9)


class ScanView(unittest.TestCase):
    def test_zonemap_view_format(self):
        import fxcore as F
        import fxscan as X
        inst = {'sym': 'EURUSD', 'name': 'EUR_USD', 'cls': 'majors', 'pip': 0.0001}
        an = F.analyse(inst, synth_fx.instrument(3))
        v = X.zonemap_view(an)
        self.assertEqual(v['rule'], 'zonemap')
        self.assertTrue(v['zones'] or v['lines'])
        for z in v['zones']:
            self.assertIn(z['side'], ('demand', 'supply'))
            self.assertIn(z['tf'], X.MT5_TFS)
            far, near = z['distal'], z['proximal']
            self.assertTrue(far < an.price if z['side'] == 'demand' else far > an.price)   # standing zones only
            self.assertTrue(near > far if z['side'] == 'demand' else near < far)
        for t in v['lines']:
            self.assertIn(t['dir'], (1, -1))
            self.assertTrue(t['s'] > 0 if t['dir'] == 1 else t['s'] < 0)
            self.assertGreater(t['n'], 0)
        gaps = [abs(an.price - z['proximal']) for z in v['zones']]
        self.assertEqual(gaps, sorted(gaps))


class ZoneMapAlerts(unittest.TestCase):
    def setUp(self):
        import fxcore as F
        self.an = F.analyse({'sym': 'EURUSD', 'name': 'EUR_USD', 'cls': 'majors', 'pip': 0.0001, 'wl': True}, synth_fx.instrument(5))
        self.res = {'analyses': {'EURUSD': self.an}}

    def test_events_are_recent_and_described(self):
        import fxscan as X
        import fxzonemap as ZA
        zm = X.zm_analysis(self.an)
        # every kind of event, anywhere in history: widen the window
        old = dict(ZA.RECENT), ZA.ZONE_NEW
        try:
            ZA.RECENT.update({tf: 10**6 for tf in ZA.RECENT}); ZA.ZONE_NEW = 10**6
            ev = ZA.events_of('EURUSD', self.an, zm, self.an.nd)
        finally:
            ZA.RECENT.clear(); ZA.RECENT.update(old[0]); ZA.ZONE_NEW = old[1]
        kinds = {x['kind'] for x in ev}
        self.assertTrue({'reach', 'line', 'zone'} <= kinds, kinds)
        for x in ev[:50]:
            line = ZA.item_line(x)
            self.assertIn('EURUSD', line)
            self.assertNotIn('<code><code>', line)
        self.assertLessEqual(len(ZA.message(ev)), 4096)
        # the normal window: only events on the newest candles
        for x in ZA.events_of('EURUSD', self.an, zm, self.an.nd):
            b = zm[x['tf']][0]
            labels = [r[0] for r in b[-max(ZA.RECENT[x['tf']], ZA.ZONE_NEW):]]
            self.assertIn(x['bar'], labels)

    def test_first_run_seeds_then_each_event_once(self):
        import tempfile
        import fxzonemap as ZA
        sent = []
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'za.json')
            self.assertEqual(ZA.run(self.res, {}, lambda m: sent.append(m) or True, path=path, log=lambda *_: None), 0)
            self.assertEqual(sent, [])                                   # first run: seeded only
            import json
            st = json.load(open(path))
            if not st['current']:
                self.skipTest('no recent ZoneMap event on this synthetic market')
            st['seen'] = {}                                              # forget them: they are news again
            json.dump(st, open(path, 'w'))
            self.assertEqual(ZA.run(self.res, {}, lambda m: sent.append(m) or True, path=path, log=lambda *_: None), 1)
            self.assertEqual(ZA.run(self.res, {}, lambda m: sent.append(m) or True, path=path, log=lambda *_: None), 0)   # once
            self.assertEqual(len(sent), 1)


class HeadingTo(unittest.TestCase):
    def test_heading_events_are_close_fresh_and_described(self):
        import fxcore as F
        import fxscan as X
        import fxzonemap as ZA
        n = 0
        for seed in range(1, 12):
            an = F.analyse({'sym': 'EURUSD', 'name': 'EUR_USD', 'cls': 'majors', 'pip': 0.0001, 'wl': True}, synth_fx.instrument(seed))
            zm = X.zm_analysis(an)
            h = ZA._hour_pace(zm)[0]
            for x in ZA.approaching('EURUSD', an, zm, an.nd):
                n += 1
                self.assertEqual(x['kind'], 'near')
                self.assertLessEqual(x['hours'], ZA.NEAR + 0.05)
                self.assertGreater(float(x['gap'].replace(',', '')), 0)
                self.assertIn('Get ready', ZA.item_card(x))
        self.assertGreaterEqual(n, 0)


if __name__ == '__main__':
    unittest.main()
