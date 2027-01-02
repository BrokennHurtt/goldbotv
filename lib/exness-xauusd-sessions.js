'use strict';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const VERSION = 'exness-xauusd-2026-12-31.v1';
// Gold XAUUSD (not XAUUSD247). Exness publishes times in UTC.
// Regular: https://get.exness.help/hc/es/articles/31342732737180
// Exceptions: https://get.exness.help/hc/en-us/articles/17923046759836-Holiday-trading-hours
// Add exceptional intervals only with dated instrument-specific evidence.
const holidays = [
  { from: Date.parse('2026-12-24T18:45:00Z'), exitsAt: Date.parse('2026-12-27T23:01:30Z'), entryAt: Date.parse('2026-12-27T23:05:00Z') },
  { from: Date.parse('2026-12-31T21:58:00Z'), exitsAt: Date.parse('2027-01-03T23:01:30Z'), entryAt: Date.parse('2027-01-03T23:05:00Z') }
];

function summer(day) {
  const year = new Date(day).getUTCFullYear();
  const march = new Date(Date.UTC(year, 2, 1));
  const november = new Date(Date.UTC(year, 10, 1));
  const starts = Date.UTC(year, 2, 8 + (7 - march.getUTCDay()) % 7, 7);
  const ends = Date.UTC(year, 10, 1 + (7 - november.getUTCDay()) % 7, 6);
  return day + 12 * HOUR >= starts && day + 12 * HOUR < ends;
}

function regular(at) {
  const day = Math.floor(at / DAY) * DAY;
  const weekday = new Date(day).getUTCDay();
  if (weekday === 6) return { mode: 'closed', until: day + DAY };
  const hourShift = summer(day) ? 0 : HOUR;
  if (weekday === 0) {
    const exitsAt = day + 22 * HOUR + hourShift + 90000;
    const entryAt = exitsAt + 210000;
    if (at < exitsAt) return { mode: 'closed', until: exitsAt };
    if (at < entryAt) return { mode: 'close-only', until: entryAt };
    return { mode: 'open', until: day + DAY };
  }
  const closeAt = day + 20 * HOUR + 58 * MINUTE + hourShift;
  if (at < closeAt) return { mode: 'open', until: closeAt };
  if (weekday === 5) return { mode: 'closed', until: day + 2 * DAY };
  const exitsAt = day + 22 * HOUR + hourShift + 30000;
  const entryAt = exitsAt + 90000;
  if (at < exitsAt) return { mode: 'closed', until: exitsAt };
  if (at < entryAt) return { mode: 'close-only', until: entryAt };
  return { mode: 'open', until: day + DAY };
}

function session(at) {
  if (!Number.isFinite(at)) throw new TypeError('Invalid XAUUSD session time');
  const holiday = holidays.find(item => at < item.entryAt);
  if (holiday && at >= holiday.from) {
    return at < holiday.exitsAt ? { mode: 'closed', until: holiday.exitsAt } :
      { mode: 'close-only', until: holiday.entryAt };
  }
  const segment = regular(at);
  return holiday ? { mode: segment.mode, until: Math.min(segment.until, holiday.from) } : segment;
}

function eligibleDuration(from, to, purpose) {
  let duration = 0;
  for (let at = from; at < to;) {
    const { mode, until } = session(at);
    const end = Math.min(to, until);
    if (mode === 'open' || (purpose === 'exit' && mode === 'close-only')) duration += end - at;
    at = end;
  }
  return duration;
}

function isScheduledClosed(from, to) {
  return Number.isFinite(from) && Number.isFinite(to) && from < to &&
    eligibleDuration(from, to, 'exit') === 0;
}

module.exports = { VERSION, session, eligibleDuration, isScheduledClosed };
