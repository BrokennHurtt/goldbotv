'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const calendar = require('../lib/exness-xauusd-sessions');
const market = require('../lib/market');
const utc = Date.parse;
const minute = 60000;

function load(name, now, deps, expose) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/' + name), 'utf8') + '\n' + expose, {
    module, __dirname, console: { warn() {} }, process: { env: {} },
    Date: class extends Date {
      static now() { return now(); }
      constructor(...args) { super(...(args.length ? args : [now()])); }
    },
    require(id) {
      if (id === './exness-xauusd-sessions') return calendar;
      assert.ok(Object.hasOwn(deps, id), id);
      return deps[id];
    }
  });
  return module.exports;
}

test('published daily, weekend, DST and dated holiday boundaries', () => {
  const cases = {
    '2026-03-06T21:57:59Z': 'open',
    '2026-03-06T21:58:00Z': 'closed',
    '2026-03-08T22:01:29Z': 'closed',
    '2026-03-08T22:01:30Z': 'close-only',
    '2026-03-08T22:05:00Z': 'open',
    '2026-11-01T22:05:00Z': 'closed',
    '2026-11-01T23:05:00Z': 'open',
    '2026-11-04T21:58:00Z': 'closed',
    '2026-11-04T23:00:30Z': 'close-only',
    '2026-11-04T23:02:00Z': 'open',
    '2026-12-24T18:44:59Z': 'open',
    '2026-12-24T18:45:00Z': 'closed',
    '2026-12-27T23:01:30Z': 'close-only',
    '2026-12-31T22:00:00Z': 'closed',
    '2027-01-01T23:30:00Z': 'closed',
    '2027-01-03T23:05:00Z': 'open'
  };
  for (const [stamp, mode] of Object.entries(cases)) assert.equal(calendar.session(utc(stamp)).mode, mode, stamp);
});

const preclose = utc('2026-11-04T21:57:00Z');
const exitReopen = utc('2026-11-04T23:00:00Z');
const entryReopen = utc('2026-11-04T23:02:00Z');
const bar = (time, o = 104, h = 105, l = 103) => ({ t: time / 1000, o, h, l, c: o });

test('M1 coverage ignores scheduled gaps but requires eligible reopening and open minutes', () => {
  const bars = [bar(preclose), bar(entryReopen)];
  const coverage = market.validateTrackerCoverage;
  assert.equal(coverage(bars, preclose, entryReopen + minute, 'entry').ok, true);
  assert.equal(coverage(bars, preclose, entryReopen + minute, 'exit').missingAt, exitReopen);
  assert.equal(coverage(bars, preclose, entryReopen + 2 * minute, 'entry').missingAt, entryReopen + minute);
  assert.equal(coverage([], preclose + minute, exitReopen, 'exit').ok, true);
});

test('provider freshness excludes closed time and rejects stale reopening history', () => {
  let now = entryReopen + 10 * minute;
  const { validate } = load('market', () => now, {}, 'module.exports.validate = validateTrackerBars;');
  const fabricated = bar(preclose + minute);
  assert.throws(() => validate([bar(preclose), fabricated]), /Stale/);
  now = exitReopen + 10000;
  assert.deepEqual(Array.from(validate([bar(preclose), fabricated]), c => c.t), [preclose / 1000]);
});

test('scanner guards force scans, stale evidence, and crossing closure during rendering', async () => {
  let now = preclose;
  let analysisCalls = 0, writes = 0;
  let evidenceEnd = utc('2026-11-04T21:45:00Z');
  let renderAt;
  const { scan } = load('scanner', () => now, {
    fs: { readFileSync: () => '{}', writeFileSync() {} }, path,
    './engine': { async analyzeEngine() {
      analysisCalls++;
      return { at: now, symbol: 'XAUUSD', price: 104, indicators: { atr: 2 },
        signal: { verdict: 'BUY', level: 100, entry: { low: 100, high: 101, type: 'limit' },
          stop_loss: 95, tp1: 110 },
        signalEvidence: () => ({ inputs: { frames: [{
          timeframe: 'M15', candles: [{ t: (evidenceEnd - 900000) / 1000 }]
        }] } }) };
    } },
    './card': { async makeCard() { if (renderAt) now = renderAt; } },
    './market': { async getCandles() { return []; } },
    './store': { async listActiveSignals() { return []; },
      async enqueueSignalAlert() { writes++; return 42; }, queueSignalEvidence() {} }
  }, 'module.exports.scan = scanCore;');
  now = preclose + minute;
  assert.equal((await scan({ force: true })).action, 'closed');
  now = exitReopen + minute;
  assert.equal((await scan({ force: true })).action, 'closed');
  assert.equal(analysisCalls, 0);
  now = entryReopen;
  evidenceEnd = utc('2026-11-04T23:00:00Z');
  assert.equal((await scan({ force: true })).action, 'data_quality');
  now = preclose;
  evidenceEnd = utc('2026-11-04T21:30:00Z');
  assert.equal((await scan({ force: true })).action, 'data_quality');
  evidenceEnd += 900000;
  renderAt = preclose + minute;
  assert.equal((await scan({ force: true })).action, 'data_quality');
  assert.equal(writes, 0);
  now = preclose;
  renderAt = undefined;
  assert.equal((await scan({ force: true })).action, 'alert');
  assert.equal(writes, 1);
});

test('tracker blocks pending fills, allows close-only exits and rejects mixed reopening or gap-through evidence', () => {
  const now = entryReopen + 5 * minute;
  const { hit } = load('tracker', () => now, { './market': market, './store': {} },
    'module.exports.hit = hit;');
  const r = { at: preclose - minute, valid_until: now, tf: 'M1', status: 'pending' };
  const check = (row, bars) => hit(row, bars, 100, 101, 95, 110, now);
  for (const at of [preclose + minute, exitReopen, exitReopen + minute]) {
    assert.equal(check(r, [bar(at, 100, 101, 99)]).filled, false);
  }
  assert.equal(check(r, [bar(entryReopen, 104, 105, 100)]).filledAt, entryReopen);
  assert.equal(check(r, [bar(entryReopen, 98, 99, 97)]).ambiguous, true);
  const open = { ...r, status: 'open', filled_at: preclose };
  assert.equal(check(open, [bar(preclose + minute, 108, 111, 107)]).tpHit, false);
  assert.equal(check(open, [bar(exitReopen, 108, 111, 107)]).ambiguous, true);
  assert.equal(check(open, [bar(exitReopen, 111, 112, 111)]).ambiguous, true);
  assert.equal(check(open, [bar(exitReopen, 108, 109, 107),
    bar(exitReopen + minute, 108, 111, 107)]).tpHit, true);
});
