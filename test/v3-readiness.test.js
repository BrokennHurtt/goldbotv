'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function load(name, context) {
  const module = { exports: {} };
  const filename = path.join(__dirname, '..', 'lib', name + '.js');
  const sandbox = { module, __dirname: path.dirname(filename), console, ...context };
  sandbox.global = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return module.exports;
}

function tracker(values, at = '2026-03-02T00:01:30Z', reserve = async () => {}) {
  let calls = 0;
  const now = Date.parse(at);
  const market = load('market', {
    Date: class extends Date { static now() { return now; } },
    process: { env: { TWELVE_KEY: 'fixture' } },
    AbortSignal,
    require(name) {
      if (name === './exness-xauusd-sessions') return require('../lib/exness-xauusd-sessions');
      assert.equal(name, './api-budget');
      return { async reserveTwelveCredit(kind) { assert.equal(kind, 'tracker'); await reserve(); } };
    },
    async fetch() {
      calls++;
      return { ok: true, async json() { return { values }; } };
    }
  });
  return { ...market, calls: () => calls };
}

function bar(datetime, open = '3000') {
  return { datetime, open, high: '3002', low: '1', close: '3001' };
}

test('tracker rejects numeric coercion and impossible UTC dates', async () => {
  await assert.rejects(tracker([bar('2026-02-29 00:00:00')]).trackerCandles(), /Invalid tracker timestamp/);
  for (const open of [true, [3000], '0xbb8', null]) {
    await assert.rejects(tracker([bar('2026-03-02 00:00:00', open)]).trackerCandles(), /Invalid tracker OHLC/);
  }
});

test('tracker retains freshness, coverage and in-flight credit sharing', async () => {
  const market = tracker([bar('2026-03-02 00:01:00'), bar('2026-03-02 00:00:00', 3000)]);
  const [a, b] = await Promise.all([market.trackerCandles(), market.trackerCandles()]);
  assert.equal(a.length, 1);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  assert.equal(market.calls(), 1);
  assert.equal(market.validateTrackerCoverage(a, a[0].t * 1000 - 60000, a[0].t * 1000 + 60000).ok, false);
  const closed = bar('2026-03-02 00:00:00');
  await assert.rejects(tracker([closed, closed]).trackerCandles(), /Duplicate/);
  await assert.rejects(tracker([bar('2026-03-02 00:02:00')]).trackerCandles(), /Future/);
  await assert.rejects(tracker([closed], '2026-03-02T00:04:00Z').trackerCandles(), /Stale/);
  await assert.rejects(tracker([bar('2026-03-02 00:01:00')]).trackerCandles(), /No closed/);
});

test('credit denial prevents provider access and a retry can reserve later', async () => {
  let attempts = 0;
  const market = tracker([bar('2026-03-02 00:00:00')], undefined, async () => {
    if (++attempts === 1) throw new Error('Budget denied');
  });
  await assert.rejects(market.trackerCandles(), /Budget denied/);
  assert.equal(market.calls(), 0);
  await market.trackerCandles();
  assert.equal(market.calls(), 1);
});

function scanner(env = {}) {
  const timers = new Map();
  const scans = [];
  let nextId = 0;
  const deps = {
    fs: { readFileSync: () => '{}', writeFileSync() {} }, path,
    './engine': { analyzeEngine: (...args) => new Promise(resolve => scans.push({ args, resolve })) },
    './card': {}, './market': {}, './store': {},
    './exness-xauusd-sessions': require('../lib/exness-xauusd-sessions'),
    './fvg06-v3': { fallback() {} }, './news': { async getNews() { return null; } }
  };
  const worker = load('scanner', {
    Date: class extends Date { static now() { return Date.parse('2026-03-02T12:00:00Z'); } },
    require(name) { assert.ok(Object.hasOwn(deps, name), name); return deps[name]; },
    process: { env }, setTimeout(fn) { timers.set(++nextId, fn); return nextId; },
    clearInterval(id) { timers.delete(id); },
    setInterval() { assert.fail('Unexpected Fast Move timer'); }
  });
  return { worker, timers, scans };
}

const wait = { signal: { verdict: 'WAIT' }, price: 3000, indicators: { atr: 10 } };
const settle = () => new Promise(resolve => setImmediate(resolve));

test('stop/start during an in-flight scheduled scan leaves one scheduler', async () => {
  const { worker, timers, scans } = scanner();
  worker.start();
  assert.equal(scans[0].args[3], undefined);
  scans[0].resolve(wait);
  await settle();
  const [[id, tick]] = timers;
  timers.delete(id);
  tick();
  assert.equal(scans.length, 2);
  worker.stop();
  worker.start();
  assert.equal(scans.length, 2);
  scans[1].resolve(wait);
  await settle();
  assert.equal(timers.size, 1);
  worker.stop();
  assert.equal(timers.size, 0);
});

test('V3 opt-in supplies WAIT fallback and leaves Fast Move off', async () => {
  const { worker, scans } = scanner({ FVG06_V3_ENABLED: '1', FAST_MOVE_ENABLED: '1' });
  worker.start();
  assert.equal(typeof scans[0].args[3], 'function');
  scans[0].resolve({ ...wait });
  await settle();
  worker.stop();
});
