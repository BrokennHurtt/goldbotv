import unittest
from datetime import datetime, timezone
from exness_pair import PairedQuote

class PairedTests(unittest.TestCase):
    def setUp(self):
        self.clock = 1798646401
        self.monotonic = 100
        self.q = PairedQuote(wall=lambda:self.clock, monotonic=lambda:self.monotonic)

    def event(self, at=1798646400, **fields):
        return dict(instrument="XAUUSD", bid="3500.1", ask=3500.3,
                    timestamp=datetime.fromtimestamp(at,timezone.utc).isoformat(), **fields)

    def test_single_event_coherent_pair(self):
        self.assertTrue(self.q.observe(self.event()))
        self.assertEqual((self.q.current()["bid"],self.q.current()["ask"]),(3500.1,3500.3))
        self.q.reset()
        self.assertIsNone(self.q.current())

    def test_split_or_nested_prices_do_not_form_pair(self):
        first=self.event(); second=self.event()
        del first["bid"]; del second["ask"]
        self.assertFalse(self.q.observe(first))
        self.assertFalse(self.q.observe(second))
        self.assertFalse(self.q.observe({"ticks":[first,second]}))
        self.assertIsNone(self.q.current())

    def test_bad_timestamp_price_or_symbol(self):
        for patch in ({"instrument":"XAUUSDm"},{"timestamp":"2026-12-30T12:00:00"},
                      {"timestamp":None},{"ask":True},{"bid":"NaN"},{"ask":3499}):
            self.assertFalse(self.q.observe({**self.event(),**patch}))
        self.assertFalse(self.q.observe(self.event(at=self.clock+1)))
        self.assertFalse(self.q.observe(self.event(at=self.clock-21)))

    def test_never_refresh_from_duplicate_or_delayed_tick(self):
        self.assertTrue(self.q.observe(self.event()))
        self.clock += 10
        self.assertFalse(self.q.observe(self.event()))
        self.assertFalse(self.q.observe(self.event(at=1798646399)))
        self.monotonic += 21
        self.assertIsNone(self.q.current())

    def test_conflicting_timestamp_requires_later_clear_pair(self):
        self.assertTrue(self.q.observe(self.event()))
        self.assertFalse(self.q.observe({**self.event(),"ask":3500.4}))
        self.assertIsNone(self.q.current())
        self.assertFalse(self.q.observe(self.event()))
        self.assertTrue(self.q.observe(self.event(at=1798646400.5)))

if __name__ == "__main__":
    unittest.main()
