"""Strict, private current-quote view of the same Exness subscription."""
from datetime import datetime
import math
import re
import time

MAX_AGE_MS = 20_000
ISO_UTC = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)")

def positive(value):
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and number > 0 else None

class PairedQuote:
    def __init__(self, symbol="XAUUSD", wall=time.time, monotonic=time.monotonic):
        self.symbol = symbol
        self.wall = wall
        self.monotonic = monotonic
        self.reset()

    def reset(self):
        self.quote = None

    def observe(self, event):
        # Only the documented tick object. Never join values from separate
        # frames, nested siblings, the legacy quote cache, or an OHLC close.
        if not isinstance(event, dict) or event.get("instrument") != self.symbol:
            return False
        bid, ask = positive(event.get("bid")), positive(event.get("ask"))
        timestamp = event.get("timestamp")
        if bid is None or ask is None or ask < bid or not isinstance(timestamp, str) or not ISO_UTC.fullmatch(timestamp):
            return False
        try:
            at = int(datetime.fromisoformat(timestamp.replace("Z","+00:00")).timestamp()*1000)
        except (ValueError, OverflowError, OSError):
            return False
        age = self.wall()*1000-at
        if not 0 <= age <= MAX_AGE_MS:
            return False
        if self.quote:
            previous = self.quote[0]
            if at <= previous["sourceAt"]:
                # No stable tie-breaker in this protocol. A conflicting pair
                # for the current timestamp makes that timestamp unusable.
                if at == previous["sourceAt"] and (bid,ask) != (previous["bid"],previous["ask"]):
                    self.quote = (previous,self.quote[1],False)
                return False
        self.quote = (dict(symbol=self.symbol, source="exness_ws", price=bid,
                           bid=bid, ask=ask, sourceAt=at), self.monotonic(),True)
        return True

    def current(self):
        if not self.quote:
            return None
        pair, received, valid = self.quote
        if valid and 0 <= self.wall()*1000-pair["sourceAt"] <= MAX_AGE_MS and 0 <= (self.monotonic()-received)*1000 <= MAX_AGE_MS:
            return pair.copy()
        return None
