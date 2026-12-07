"""cot.py: parsing CFTC rows, picking our contract, the COT index."""
import datetime as dt
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import cot as C  # noqa: E402


def row(name, date, sl, ss, cl, cs, nl, ns, oi=100000, code='099741'):
    return {'market_and_exchange_names': name, 'report_date_as_yyyy_mm_dd': date + 'T00:00:00.000', 'cftc_contract_market_code': code,
            'open_interest_all': str(oi), 'noncomm_positions_long_all': str(sl), 'noncomm_positions_short_all': str(ss),
            'noncomm_postions_spread_all': '5', 'comm_positions_long_all': str(cl), 'comm_positions_short_all': str(cs),
            'nonrept_positions_long_all': str(nl), 'nonrept_positions_short_all': str(ns),
            'noncomm_positions_long_old': '1', 'change_in_noncomm_long_all': '7', 'pct_of_oi_noncomm_long_all': '9', 'traders_noncomm_long_all': '3'}


class Cot(unittest.TestCase):
    def test_net_positions_use_the_all_columns_only(self):
        r = C.parse_rows([row('EURO FX - CHICAGO MERCANTILE EXCHANGE', '2026-12-01', 200, 50, 80, 260, 40, 10)])[0]
        self.assertEqual((r['spec'], r['comm'], r['small'], r['oi']), (150, -180, 30, 100000))

    def test_pick_takes_our_contract_not_the_cross_rate_or_the_micro(self):
        rows = C.parse_rows([row('EURO FX - CHICAGO MERCANTILE EXCHANGE', '2026-12-01', 2, 1, 1, 2, 1, 1),
                             row('EURO FX - CHICAGO MERCANTILE EXCHANGE', '2026-11-24', 3, 1, 1, 2, 1, 1),
                             row('EURO FX/BRITISH POUND XRATE - CHICAGO MERCANTILE EXCHANGE', '2026-12-01', 9, 1, 1, 2, 1, 1, code='299741')])
        got = C.pick('EUR', rows)
        self.assertEqual([r['date'] for r in got], ['2026-11-24', '2026-12-01'])
        gold = C.parse_rows([row('GOLD - COMMODITY EXCHANGE INC.', '2026-12-01', 5, 1, 1, 2, 1, 1, oi=500000, code='088691'),
                             row('MICRO GOLD - COMMODITY EXCHANGE INC.', '2026-12-01', 5, 1, 1, 2, 1, 1, oi=900000, code='088695')])
        self.assertEqual(C.pick('GOLD', gold)[0]['name'], 'GOLD - COMMODITY EXCHANGE INC.')

    def test_index_is_the_place_in_its_own_range(self):
        self.assertEqual(C.index(list(range(26)), 26), 100)
        self.assertEqual(C.index(list(range(25, -1, -1)), 26), 0)
        self.assertEqual(C.index([0] * 13 + [10] * 12 + [5], 26), 50)
        self.assertIsNone(C.index([1, 2, 3], 26))                       # too few weeks
        self.assertIsNone(C.index([4] * 26, 26))                        # no range

    def test_run_builds_each_market_and_lists_the_missing(self):
        def get(url):
            if 'EURO' not in url:
                return []
            d0 = dt.date(2026, 12, 1)
            return [row('EURO FX - CHICAGO MERCANTILE EXCHANGE', (d0 - dt.timedelta(weeks=k)).isoformat(), 100 + 160 - k, 100, 50, 60, 5, 5) for k in range(160)]
        res = C.run(dt.datetime(2026, 12, 7, tzinfo=dt.timezone.utc), get)
        m = res['markets']['EUR']
        self.assertEqual((m['date'], m['spec']['net'], m['spec']['chg'], m['spec']['i156'], m['spec']['i26']), ('2026-12-01', 160, 1, 100, 100))
        self.assertEqual(m['comm']['i156'], None)                       # flat: no range
        self.assertIn('GOLD', res['missing'])

    def test_a_contract_that_stopped_reporting_is_left_out(self):
        def get(url):
            d0 = dt.date(2026, 12, 1)
            if 'EURO' in url:
                return [row('EURO FX - CHICAGO MERCANTILE EXCHANGE', (d0 - dt.timedelta(weeks=k)).isoformat(), 100 + k, 100, 50, 60, 5, 5) for k in range(60)]
            if 'NIKKEI' in url:
                return [row('NIKKEI STOCK AVERAGE - CHICAGO MERCANTILE EXCHANGE', (d0 - dt.timedelta(weeks=k)).isoformat(), 100 + k, 100, 50, 60, 5, 5, code='240741') for k in range(40, 90)]
            return []
        res = C.run(dt.datetime(2026, 12, 7, tzinfo=dt.timezone.utc), get)
        self.assertIn('EUR', res['markets'])
        self.assertNotIn('JPN225', res['markets'])
        self.assertIn('JPN225', res['missing'])


if __name__ == '__main__':
    unittest.main()
