"""fxbias.py: the futures markets behind a symbol and the two context lines of an alert card."""
import datetime as dt
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import fxbias as B  # noqa: E402

NOW = dt.datetime(2026, 12, 7, tzinfo=dt.timezone.utc)
G = lambda net, chg, i: {'net': net, 'chg': chg, 'i26': i, 'i156': i}   # noqa: E731
COT = {'markets': {'EUR': {'date': '2026-12-01', 'spec': G(85000, 4000, 82)}, 'JPY': {'date': '2026-12-01', 'spec': G(-60000, -2000, 8)},
                   'GOLD': {'date': '2026-12-01', 'spec': G(200000, -5000, 95)}, 'AUD': {'date': '2026-12-01', 'spec': G(30000, 100, 60)}}}


class Bias(unittest.TestCase):
    def test_legs(self):
        self.assertEqual(B.legs('EURUSD'), [('EUR', 1)])
        self.assertEqual(B.legs('USDJPY'), [('JPY', -1)])
        self.assertEqual(B.legs('EURJPY'), [('EUR', 1), ('JPY', -1)])
        self.assertEqual(B.legs('XAUUSD'), [('GOLD', 1)])
        self.assertEqual(B.legs('XAUAUD'), [('GOLD', 1), ('AUD', -1)])
        self.assertEqual(B.legs('NAS100'), [('NAS100', 1)])
        self.assertEqual(B.legs('US100.cash'), [('NAS100', 1)])
        self.assertEqual(B.legs('USDSEK'), [])                           # no futures market we read
        self.assertEqual(B.legs('EURSEK'), [])

    def test_cot_line_reads_each_leg_the_right_way_round(self):
        self.assertEqual(B.cot_line('EURUSD', 1, COT), 'Futures, 1 Dec: big funds net long EUR (82 of 100, adding) · with this buy')
        self.assertIn('against this sell', B.cot_line('EURUSD', -1, COT))
        # funds long the euro and short the yen: both say EURJPY up; USDJPY up too (short yen)
        self.assertTrue(B.cot_line('EURJPY', 1, COT).endswith('with this buy'))
        self.assertIn('net short JPY (8 of 100, adding), near its 3-year low', B.cot_line('USDJPY', 1, COT))
        self.assertTrue(B.cot_line('USDJPY', 1, COT).endswith('with this buy'))
        self.assertTrue(B.cot_line('XAUAUD', 1, COT).endswith('mixed'))   # long gold, but long the Australian dollar too
        self.assertIn('net long gold (95 of 100, cutting), near its 3-year high', B.cot_line('XAUUSD', 1, COT))
        self.assertIsNone(B.cot_line('USDSEK', 1, COT))
        self.assertIsNone(B.cot_line('EURUSD', 1, {}))

    def test_season_line(self):
        rows = [[0.0, 0, 0, 0.0, 0, 0] for _ in range(11)] + [[1.1, 7, 10, 1.3, 14, 20]]
        se = {'symbols': {'XAUUSD': rows}}
        self.assertEqual(B.season_line('XAUUSD', 1, se, NOW), 'December in past years: up 14 of 20, average +1.3% · with this buy')
        self.assertTrue(B.season_line('XAUUSD', -1, se, NOW).endswith('against this sell'))
        rows[11] = [0.2, 5, 10, -0.1, 11, 20]
        self.assertTrue(B.season_line('XAUUSD', 1, se, NOW).endswith('no clear lean'))   # more up years but a negative average
        self.assertIsNone(B.season_line('EURUSD', 1, se, NOW))

    def test_lines_never_fail_the_alert(self):
        self.assertEqual(B.lines('EURUSD', 1, None), [])
        self.assertEqual(B.lines('EURUSD', 1, {'cot': 'x', 'season': 3}, NOW), [])
        self.assertEqual(len(B.lines('XAUUSD', 1, {'cot': COT, 'season': {}}, NOW)), 1)


if __name__ == '__main__':
    unittest.main()


class QuietWhenNothingNew(unittest.TestCase):
    """Owner 2026-12-17: no 'No new trades' / 'No trades today' / 'No new trade ideas' messages."""
    def test_the_forex_check_needs_something_new(self):
        import fxnotify as N
        self.assertFalse(N.has_new({}))
        self.assertFalse(N.has_new({'signals': [], 'watch': [], 'gone': [{'sym': 'EURUSD'}]}))
        self.assertTrue(N.has_new({'signals': [{'sym': 'EURUSD'}]}))
        self.assertTrue(N.has_new({'watch': [{'sym': 'XAUUSD'}]}))
        self.assertFalse(N.has_setups({'signals': [], 'watch': [{'sym': 'EURUSD', 'wl': False}]}))
        self.assertTrue(N.has_setups({'signals': [{'sym': 'EURUSD', 'kind': 'BUY'}]}))

    def test_the_daily_stock_message_needs_an_idea(self):
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), 'stock_scanner'))
        import notify as SN
        self.assertFalse(SN.has_ideas({'signals': [], 'exits': []}))
        self.assertFalse(SN.has_ideas({'signals': [{'kind': 'BUY', 'symbol': 'AAPL'}]}, {'AAPL'}))      # muted
        self.assertTrue(SN.has_ideas({'signals': [{'kind': 'WATCH', 'symbol': 'AAPL'}]}))
        self.assertTrue(SN.has_ideas({'signals': [], 'exits': [{'symbol': 'MSFT'}]}))
        self.assertTrue(SN.has_ideas({'signals': [], 'data_warning': 'prices are a day old'}))
