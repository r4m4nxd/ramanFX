"""ownerzones.py: the owner's zones, on the candles he drew them on (AUDUSD and EURUSD, monthly and weekly)."""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import arrival as A  # noqa: E402
import ownerzones as OZ  # noqa: E402
import zones as Z  # noqa: E402

with open(os.path.join(HERE, 'fixtures', 'ownerzones.json')) as f:
    FX = json.load(f)

# (chart, side, low, high): the zones on his sheets of 2026-12-02
HIS = [('AUDUSD_MN', 'S', 0.6943, 0.7067), ('AUDUSD_MN', 'D', 0.6421, 0.6544), ('AUDUSD_MN', 'S', 0.7261, 0.7661),
       ('AUDUSD_W1', 'S', 0.6940, 0.7067), ('AUDUSD_W1', 'D', 0.6421, 0.6544), ('AUDUSD_W1', 'D', 0.6833, 0.6887),
       ('EURUSD_MN', 'S', 1.1546, 1.1711),
       ('EURUSD_W1', 'S', 1.1579, 1.1711), ('EURUSD_W1', 'D', 1.0732, 1.0878), ('EURUSD_W1', 'S', 1.1140, 1.1272)]


def zones_of(key):
    S = A.series_of([Z.Bar(*r[:5]) for r in FX[key]], key.split('_')[1])
    return S, OZ.detect(S)


class OwnerZones(unittest.TestCase):
    def test_his_ten_zones_on_both_feeds(self):
        for feed in ('_PEP', ''):                 # Pepperstone (his charts, the live scan) and OANDA: a few tenths of a pip apart
            cache = {}
            for key, side, lo, hi in HIS:
                S, zs = cache.setdefault(key, zones_of(key + feed))
                hit = [z for z in zs if ('D' if z.dir > 0 else 'S') == side and abs(z.lo - lo) < 0.0012 and abs(z.hi - hi) < 0.0012]
                self.assertTrue(hit, f'{key}{feed} {side} {lo}-{hi} not found')

    def test_a_next_candle_dipping_back_in_is_a_test_not_a_reason_to_drop_the_zone(self):
        S, zs = zones_of('EURUSD_W1_PEP')         # the week after the move dipped 0.3 pip into his weekly demand
        z = next(z for z in zs if z.dir > 0 and abs(z.lo - 1.0732) < 0.0012 and abs(z.hi - 1.0878) < 0.0012)
        self.assertTrue(z.tested and not z.removed)

    def test_a_wick_through_the_far_edge_breaks_the_zone(self):
        S, zs = zones_of('AUDUSD_W1')
        z = next(z for z in zs if z.dir > 0 and abs(z.lo - 0.6833) < 0.0006)
        self.assertTrue(z.removed)
        self.assertLess(S.L[z.removed_bar], z.dist)                       # a wick went through
        self.assertFalse(any(S.L[j] < z.dist for j in range(z.sa_bar - 1, z.removed_bar, -1)))   # ... and it is the first one

    def test_standing_zones_were_never_pierced(self):
        for key in FX:
            if key.startswith('note'):
                continue
            S, zs = zones_of(key)
            for z in zs:
                if not z.removed:
                    self.assertFalse(any((S.L[j] < z.dist) if z.dir > 0 else (S.H[j] > z.dist) for j in range(z.sa_bar - 1, 0, -1)))

    def test_flat_candles_do_not_crash(self):
        rows = [['t%03d' % i, 1.0, 1.0, 1.0, 1.0] for i in range(60)] + [['a', 1.0, 1.3, 1.0, 1.3], ['b', 1.3, 1.4, 1.25, 1.35]]
        S = A.series_of([Z.Bar(*r) for r in rows], 'D1')
        OZ.detect(S)                                              # a market with no ticks (zero-range candles) before a move

    def test_shapes(self):
        for key in FX:
            if key.startswith('note'):
                continue
            S, zs = zones_of(key)
            self.assertTrue(zs)
            for z in zs:
                self.assertTrue(1 <= z.base_n <= OZ.MAX_BASE)
                self.assertGreater(z.h, 0)
                self.assertLessEqual(z.h, OZ.MAX_H * (S.atr(z.leg_bar) or S.atr(1)) + 1e-9)
                self.assertTrue((z.dist < z.prox) if z.dir > 0 else (z.dist > z.prox))


if __name__ == '__main__':
    unittest.main()
