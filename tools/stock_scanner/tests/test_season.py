"""season.py: the monthly seasonality table."""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import season as SE  # noqa: E402


def history(years, jan=2.0, other=-0.1, start=2000, jan_late=None):
    """Closes of every month: January +jan % (jan_late % from the 11th year on), every other month +other %."""
    out, c = [(f'{start - 1}-12-01', 100.0)], 100.0
    for y in range(start, start + years):
        for m in range(1, 13):
            j = jan_late if jan_late is not None and y >= start + 10 else jan
            c *= 1 + (j if m == 1 else other) / 100
            out.append((f'{y}-{m:02d}-01', c))
    return out


class Season(unittest.TestCase):
    def test_each_month_is_averaged_over_its_own_years(self):
        t = SE.table(history(25))
        self.assertEqual(len(t), 12)
        self.assertEqual(t[0], [2.0, 10, 10, 2.0, 20, 20])              # January: up every year, 10 and 20 year windows
        self.assertEqual(t[5], [-0.1, 0, 10, -0.1, 0, 20])

    def test_a_short_history_counts_only_the_years_it_has(self):
        t = SE.table(history(7))
        self.assertEqual(t[0][2], 7)
        self.assertEqual(t[0][5], 7)
        self.assertEqual(SE.reading(t, 1), (2.0, 7, 7))
        self.assertIsNone(SE.reading(SE.table(history(3)), 1))          # under 5 years: nothing to say

    def test_a_missing_month_is_not_bridged(self):
        h = [x for x in history(10) if x[0] != '2005-03-01']
        ch = SE.changes(h)
        self.assertFalse(any(y == 2005 and m in (3, 4) for y, m, _ in ch))   # neither March nor the April after the gap

    def test_the_last_ten_years_can_differ_from_twenty(self):
        t = SE.table(history(20, jan=-1.0, jan_late=3.0))
        self.assertEqual(t[0][0], 3.0)
        self.assertEqual(t[0][3], 1.0)
        self.assertEqual((t[0][1], t[0][4]), (10, 10))


if __name__ == '__main__':
    unittest.main()
