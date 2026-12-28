'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function load(name, context, expose = '', source = fs.readFileSync(require.resolve('../lib/' + name), 'utf8')) {
  const module = { exports: {} };
  vm.runInNewContext(source + '\n' + expose, { module, __dirname, process: { env: {} }, ...context });
  return module.exports;
}

// 2026-12-21T12:00:03Z is a Monday; the M15 slot boundary is 12:00:00Z.
// getCandles returns 201 bars (array index 0..200); closedStrategyCandles
// drops index 200 (the still-forming candle), so ce = array indices 0..199.
const date = Date.parse('2026-12-21T12:00:03Z');
const spans = { M15: 900, H1: 3600, H4: 14400 };

const BULL_TREND = {
  ema: (_x, n) => [{ 9: 103, 20: 103, 21: 100, 50: 100 }[n]],
  rsi: () => [55], adx: () => [28], atr: () => [10]
};
const BEAR_TREND = {
  ema: (_x, n) => [{ 9: 81, 20: 82, 21: 85, 50: 85 }[n]],
  rsi: () => [45], adx: () => [28], atr: () => [10]
};

// fixtureDefaults per direction: M15 close 117 (BUY) / 83 (SELL), price at index 199.
function fixture({ m15 = {}, h1 = {}, h4 = {}, zones = [], dir = 'BUY' }) {
  const base = {
    M15: { o: dir === 'BUY' ? 116 : 82, h: dir === 'BUY' ? 118 : 85, l: dir === 'BUY' ? 114 : 80, c: dir === 'BUY' ? 117 : 83 },
    H1: { o: dir === 'BUY' ? 116 : 82, h: dir === 'BUY' ? 121 : 85, l: dir === 'BUY' ? 114 : 80, c: dir === 'BUY' ? 117 : 83 },
    H4: { o: 100, h: 105, l: 95, c: 100 }
  };
  const candles = {};
  for (const tf of ['M15', 'H1', 'H4']) {
    const first = Math.floor(date / 1000 / spans[tf]) * spans[tf] - spans[tf] * 200;
    const bars = Array.from({ length: 201 }, (_, i) => ({ ...base[tf], t: first + i * spans[tf], v: i }));
    Object.defineProperties(bars, { provider: { value: tf === 'H4' ? 'twelvedata' : 'mt5' },
      sourceSymbol: { value: tf === 'H4' ? 'XAU/USD' : 'XAUUSD' } });
    candles[tf] = bars;
  }
  for (const [i, bar] of Object.entries(m15)) Object.assign(candles.M15[i], bar);
  for (const [i, bar] of Object.entries(h1)) Object.assign(candles.H1[i], bar);
  for (const [i, bar] of Object.entries(h4)) Object.assign(candles.H4[i], bar);
  return { candles, zones };
}

function runEngine({ m15, h1, h4, zones, dir }) {
  const fx = fixture({ m15, h1, h4, zones, dir });
  const trend = dir === 'BUY' ? BULL_TREND : BEAR_TREND;
  const context = {
    Date: class extends Date { static now() { return date; } },
    require: name => ({
      './market': { getCandles: async (_s, tf, n) => {
        assert.equal(n, 200);
        return fx.candles[tf];
      } },
      './ind': trend,
      './smc': { fvgs: () => fx.zones, bprs: () => [], findOB: () => null }
    })[name]
  };
  return load('engine', context).analyzeEngine('XAUUSD', 'intraday', 12);
}

test('BUY: a confirmed M15 close below a bull FVG low invalidates the zone even if price recovered', async () => {
  const result = await runEngine({ dir: 'BUY',
    m15: { 155: { o: 115, h: 116, l: 113, c: 114 }, 199: { o: 118, h: 120.5, l: 117.5, c: 120 } },
    h1: { 199: { c: 120 } },
    zones: [{ type: 'bull', low: 115, high: 117, i: 150 }] });
  assert.equal(result.signal.verdict, 'WAIT');
  assert.match(result.signal.rationale, /No BUY level in range/);
});

test('BUY: the next nearest zone takes over after the nearest zone is invalidated', async () => {
  const result = await runEngine({ dir: 'BUY',
    m15: { 155: { o: 115, h: 116, l: 113, c: 114 }, 199: { o: 118, h: 120.5, l: 117.5, c: 120 } },
    h1: { 199: { c: 120 } },
    zones: [{ type: 'bull', low: 115, high: 117, i: 150 },
            { type: 'bull', low: 116.5, high: 119, i: 180 }] });
  assert.equal(result.signal.verdict, 'BUY');
  assert.equal(result.signal.level, 119);
  assert.equal(result.signal.entry.low, 117.46);
  assert.equal(result.signal.entry.high, 120.54);
  assert.equal(result.signal.entry.type, 'market');
  const evidence = result.signalEvidence();
  assert.equal(evidence.setup_evidence.kind, 'FVG-06');
  assert.deepEqual([evidence.setup_evidence.low, evidence.setup_evidence.high, evidence.setup_evidence.side], [116.5, 119, 'bull']);
  assert.equal(evidence.setup_evidence.valid, true);
  assert.equal(evidence.setup_evidence.first_invalidation_candle, null);
});

test('BUY: a wick into a bull FVG with no close below its low keeps the zone valid', async () => {
  const result = await runEngine({ dir: 'BUY',
    m15: { 160: { o: 118, h: 118.4, l: 115.5, c: 117.8 }, 199: { o: 118, h: 120.5, l: 117.5, c: 120 } },
    h1: { 199: { c: 120 } },
    zones: [{ type: 'bull', low: 115, high: 117, i: 150 }] });
  assert.equal(result.signal.verdict, 'BUY');
  assert.equal(result.signal.level, 117);
  assert.equal(result.signal.entry.low, 115.46);
  assert.equal(result.signal.entry.high, 118.54);
  assert.equal(result.signal.entry.type, 'limit');
  const evidence = result.signalEvidence();
  assert.equal(evidence.setup_evidence.valid, true);
  assert.equal(evidence.setup_evidence.touched, true);
  assert.equal(evidence.setup_evidence.first_invalidation_candle, null);
});

test('SELL: a confirmed M15 close above a bear FVG high invalidates the zone even if price fell back', async () => {
  const result = await runEngine({ dir: 'SELL',
    m15: { 155: { o: 83, h: 84.5, l: 82.5, c: 84 }, 199: { o: 82, h: 82.5, l: 79.5, c: 80 } },
    h1: { 199: { c: 80 } },
    zones: [{ type: 'bear', low: 81, high: 83, i: 150 }] });
  assert.equal(result.signal.verdict, 'WAIT');
  assert.match(result.signal.rationale, /No SELL level in range/);
});

test('SELL: the next nearest zone takes over; a wick above the high does not invalidate', async () => {
  const result = await runEngine({ dir: 'SELL',
    m15: { 155: { o: 83, h: 84.5, l: 82.5, c: 84 }, 160: { o: 81, h: 83.4, l: 80, c: 82.5 },
            199: { o: 82, h: 82.5, l: 79.5, c: 80 } },
    h1: { 199: { c: 80 } },
    zones: [{ type: 'bear', low: 81, high: 83, i: 150 },
            { type: 'bear', low: 82, high: 84, i: 180 }] });
  assert.equal(result.signal.verdict, 'SELL');
  assert.equal(result.signal.level, 82);
  assert.equal(result.signal.entry.low, 80.46);
  assert.equal(result.signal.entry.high, 83.54);
  assert.equal(result.signal.entry.type, 'market');
  const evidence = result.signalEvidence();
  assert.equal(evidence.setup_evidence.kind, 'FVG-06');
  assert.deepEqual([evidence.setup_evidence.low, evidence.setup_evidence.high, evidence.setup_evidence.side], [82, 84, 'bear']);
  assert.equal(evidence.setup_evidence.valid, true);
  assert.equal(evidence.setup_evidence.first_invalidation_candle, null);
});

test('invalidation only counts closed candles: a wick and close in the forming candle never exclude a zone', async () => {
  // Index 200 is the still-forming M15 candle (dropped by closedStrategyCandles).
  // It closes at 114.5, below the zone low of 115, but must not invalidate.
  const result = await runEngine({ dir: 'BUY',
    m15: { 160: { o: 118, h: 118.4, l: 115.5, c: 117.8 },
           199: { o: 118, h: 120.5, l: 117.5, c: 120 },
           200: { o: 120, h: 121, l: 113.5, c: 114.5 } },
    h1: { 199: { c: 120 } },
    zones: [{ type: 'bull', low: 115, high: 117, i: 150 }] });
  assert.equal(result.signal.verdict, 'BUY');
  assert.equal(result.signal.level, 117);
  assert.equal(result.signalEvidence().setup_evidence.valid, true);
});
