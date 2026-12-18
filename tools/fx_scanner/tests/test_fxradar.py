import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
for p in (os.path.dirname(HERE), os.path.join(os.path.dirname(os.path.dirname(HERE)), 'stock_scanner')):
    if p not in sys.path:
        sys.path.insert(0, p)

import fxradar as R  # noqa: E402


def z(tf, side, p, x, t=0, m='2026-01-01T00:00'):
    return {'tf': tf, 'side': side, 'proximal': p, 'distal': x, 'touches': t, 'strong': 1, 'base_start': m}


ZS = [z('H4', 'demand', 100, 98), z('D1', 'demand', 96, 90), z('H4', 'supply', 120, 122), z('W1', 'supply', 150, 160), z('H1', 'demand', 104, 103)]


def shard(px, bars, zs=ZS):
    return {'major': {'instruments': {'AAA': {'sym': 'AAA', 'price': px, 'digits': 2, 'cls': 'major', 'group': 'FX MAJORS',
                                               'mt5': {'zones': zs}, 'bars': {'H1': bars}}}}}


def bar(i, o, h, l, c):
    return [f'2026-02-01T{i:02d}:00', o, h, l, c]


class Radar(unittest.TestCase):
    def test_pick_nearest_or_inside(self):
        self.assertEqual(R.pick(ZS, 110, R.HZ['swing'], 'demand')['proximal'], 100)
        self.assertEqual(R.pick(ZS, 110, R.HZ['swing'], 'supply')['proximal'], 120)
        self.assertEqual(R.pick(ZS, 95, R.HZ['swing'], 'demand')['tf'], 'D1')
        both = ZS + [z('D1', 'demand', 101, 97)]
        self.assertEqual(R.pick(both, 99.5, R.HZ['swing'], 'demand')['tf'], 'D1')      # inside both: the bigger chart
        self.assertIsNone(R.pick(ZS, 110, R.HZ['pos'], 'demand'))

    def test_states(self):
        d, s = {'p': 100, 'x': 98}, {'p': 120, 'x': 122}
        self.assertEqual([R.state_of(px, d, s) for px in (99, 103, 110, 117, 121)], ['id', 'nd', 'fv', 'ns', 'is'])
        self.assertEqual(R.state_of(101, d, None), 'nd')
        self.assertEqual(R.state_of(110, d, None), 'open')
        self.assertEqual(R.state_of(100, {'p': 101, 'x': 99}, {'p': 100, 'x': 102}), 'mix')

    def test_targets(self):
        self.assertEqual(R.targets('demand', {'p': 100, 'x': 98}, {'p': 120, 'x': 122}), [102, 110, 116])
        self.assertEqual(R.targets('supply', {'p': 120, 'x': 122}, {'p': 100, 'x': 98}), [118, 110, 104])
        self.assertEqual(R.targets('demand', {'p': 100, 'x': 98}, None), [102, None, None])

    def test_step_stop_first_and_targets_in_order(self):
        tr = {'side': 'demand', 'hz': 'swing', 'e': 100, 'x': 98, 't': [102, 110, 116], 'hit': 0}
        a = R.step(dict(tr), bar(1, 100, 111, 99, 105), entry_bar=True)
        self.assertEqual((a['hit'], a.get('r')), (0, None))                     # the entry candle never counts a target
        a = R.step(a, bar(2, 105, 111, 101, 110))
        self.assertEqual(a['hit'], 2)
        b = R.step(dict(a), bar(3, 110, 117, 97, 100))
        self.assertEqual((b['r'], b['hit']), ('stop', 2))                       # stop and target in one candle: the stop
        c = R.step(dict(a), bar(3, 110, 117, 109, 116))
        self.assertEqual((c['r'], c['hit']), ('target', 3))
        skip = R.step({**tr, 't': [106, 104, 108]}, bar(2, 100, 105, 99, 104))
        self.assertEqual(skip['hit'], 0)                                        # target 2 before target 1 does not count

    def test_run_logs_a_touch_of_a_zone_known_before(self):
        with tempfile.TemporaryDirectory() as d:
            o, lg, stp = (os.path.join(d, n) for n in ('r.json', 'l.json', 's.json'))
            sent = []
            kw = dict(notify=True, out=o, log_path=lg, state_path=stp, log=lambda *_: None)
            prefs = {'watch': ['AAA'], 'mutes': [], 'alerts': [], 'quiet': None}
            b = [bar(1, 110, 111, 109, 110)]
            R.run(shard(110, b), prefs, lambda m: sent.append(m) or True, **kw)
            self.assertEqual(sent, [])                                          # first run only seeds
            b += [bar(2, 110, 110, 99.5, 101), bar(3, 101, 103, 100.5, 102.5)]
            R.run(shard(102.5, b), prefs, lambda m: sent.append(m) or True, **kw)
            log = R._load(lg)
            tr = [t for t in log['open'] if t['hz'] == 'swing'][0]
            self.assertEqual((tr['e'], tr['x'], tr['t'], tr['hit'], tr['o']), (100, 98, [102, 110, 116], 1, '2026-02-01T02:00'))
            self.assertEqual(len(sent), 1)                                      # middle -> close to the buy area
            self.assertIn('is close to', str(sent[0][0]))
            b += [bar(4, 102.5, 103, 97, 97.5)]
            R.run(shard(97.5, b, [x for x in ZS if x['proximal'] != 100]), prefs, lambda m: sent.append(m) or True, **kw)
            log = R._load(lg)
            done = [t for t in log['closed'] if t['hz'] == 'swing'][0]
            self.assertEqual((done['r'], done['hit']), ('stop', 1))             # the zone broke and is still counted
            self.assertEqual(log['summary']['swing'], {'n': 1, 't1': 1, 't2': 0, 't3': 0, 'stop': 0})
            R.run(shard(97.5, b, [x for x in ZS if x['proximal'] != 100]), prefs, lambda m: sent.append(m) or True, **kw)
            self.assertEqual(len(R._load(lg)['closed']), len(log['closed']))   # same candles twice: nothing new

    def test_unwatched_symbol_sends_nothing(self):
        before = {'AAA|swing': 'fv'}
        m = R.build(shard(99, []))
        self.assertEqual(R.changes(m, before, [])[0], [])
        a = R.changes(m, before, ['AAA'])[0]
        self.assertEqual((a[0]['inside'], a[0]['side']), (True, 'demand'))
        self.assertEqual(R.changes(R.build(shard(103, [])), {'AAA|swing': 'id'}, ['AAA'])[0], [])   # leaving is not news


if __name__ == '__main__':
    unittest.main()
