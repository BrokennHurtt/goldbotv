'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const minute = 60000;
const start = Date.UTC(2026, 11, 30, 1, 30);
const expiry = start + 3 * minute;
const original = { id: 298, at: start + 5321, valid_until: expiry - 1000, symbol: 'XAUUSD',
  status: 'pending', src: 'scan', entry_low: 3541.3, entry_high: 3543.14, sl: 3547.01, tp1: 3536.94, verdict: 'SELL' };
const bar = (i, o = 3545, h = 3546, l = 3544, c = 3545) => ({t: (start + minute * i) / 1000, o,h,l,c});
const fill = bar(1, 3543, 3544, 3542, 3543);
const stop = bar(2, 3545, 3548, 3544, 3546);
const snap = (provider, bars) => ({ provider, bars, sourceSymbol: provider === 'mt5' ? 'XAUUSD' : 'XAU/USD',
  priceBasis: provider === 'mt5' ? 'bid' : 'provider_ohlc' });
const lib = name => fs.readFileSync(path.join(__dirname, '..', 'lib', name + '.js'), 'utf8');

function marketHarness(now, fetch, reserve) {
  const mod = { exports: {} };
  const context = { module: mod, exports: mod.exports, fetch, AbortSignal, global: {},
    process: { env: { TWELVE_KEY: 'fixture' } },
    Date: class extends Date { static now() { return now(); } },
    require: id => {
      if (id === './exness-xauusd-sessions') return require('../lib/exness-xauusd-sessions');
      assert.equal(id, './api-budget');
      return { reserveTwelveCredit: reserve };
    } };
  vm.runInNewContext(lib('market'), context);
  return mod.exports;
}
const validators = marketHarness(() => expiry, () => assert.fail('unexpected fetch'), () => assert.fail('unexpected budget'));

function harness(initial = original) {
  let row = { ...initial }, now = expiry, tracker;
  const attempts = [], alerts = [], offers = {};
  const clone = value => JSON.parse(JSON.stringify(value));
  const store = {
    listActiveSignals: async () => ['pending','open'].includes(row.status) ? [clone(row)] : [],
    async enqueueVerifiedEntryAlert(id, filledAt, _msg, provenance, closure) {
      assert.equal(id, row.id);
      if (!['pending','open'].includes(row.status) || row.tracker_fill_provenance) return false;
      if (row.status === 'pending') alerts.push('entry');
      row = { ...row, status:'open', filled_at:filledAt, tracker_fill_provenance:clone(provenance), ...closure?.patch };
      if (closure) alerts.push('closure');
      return true;
    },
    async enqueueClosureAlert(id, patch, message) {
      assert.equal(id,row.id);
      if (!['pending','open'].includes(row.status)) return false;
      row = { ...row, ...patch };
      alerts.push(message.split('\n')[0]);
      return true;
    }
  };
  function restart() {
    const module = { exports: {} };
    class Clock extends Date {
      static now() { return now; }
      constructor(...args) { super(...(args.length ? args : [now])); }
    }
    vm.runInNewContext(lib('tracker'), {
      module, Date: Clock, process: { env: {} }, console: { warn(){}, error(){} },
      require: id => {
        if (id === './exness-xauusd-sessions') return require('../lib/exness-xauusd-sessions');
        if (id === './store') return store;
        assert.equal(id, './market');
        return { ...validators, biquotePrice: async () => row.status === 'open' ? { bid: 3545, ask: 3546 } : { bid: 3542, ask: 3543 },
          async trackerSnapshot(provider) {
            attempts.push(provider);
            if (!offers[provider]) throw new Error('unavailable');
            return snap(provider, offers[provider]);
          } };
      }
    });
    tracker = module.exports;
  }
  restart();
  return { offers, attempts, alerts, restart, row: () => row,
    async tick(at = now) { now = at; return tracker.updateOpen(); } };
}

test('#298: creation overlap remains ambiguous even with MT5 coverage and a later SL', async () => {
  const h = harness({ ...original, valid_until: start + 120*minute + 5321 });
  const end = start + 121*minute;
  const rest = Array.from({length:119}, (_,i)=>bar(i+2));
  h.offers.mt5 = [bar(0,3539.3,3545.8,3538.78,3545.248),bar(1,3545.298,3547.378,3544.873,3547.137),...rest];
  h.offers.twelvedata = h.offers.mt5.slice(0,-1);
  await h.tick(end);
  assert.equal(h.row().status,'pending');
  await h.tick(end + 180000);
  assert.equal(h.row().status,'expired');
  assert.equal(h.row().hit_price,null);
  assert.equal(h.row().filled_at,undefined);
  assert.deepEqual(h.alerts,['EXPIRED — UNVERIFIED']);
});

test('expiry during a scheduled close preserves the original deadline and sends one atomic closure', async () => {
  const close = Date.parse('2026-11-04T21:58:00Z');
  const deadline = close + 3 * minute;
  const beforeClose = { t: (close - minute) / 1000, o: 3545, h: 3546, l: 3544, c: 3545 };
  const bogusFill = { t: close / 1000, o: 3543, h: 3544, l: 3542, c: 3543 };
  const h = harness({ ...original, at: close - minute, valid_until: deadline });
  h.offers.mt5 = [beforeClose, bogusFill];
  await h.tick(deadline - 1);
  assert.equal(h.row().status, 'pending');
  h.restart();
  await h.tick(deadline);
  assert.equal(h.row().status, 'expired');
  assert.equal(h.row().closed_at, deadline);
  assert.equal(h.row().filled_at ?? null, null);
  assert.equal(h.alerts.length, 1);
  assert.doesNotMatch(h.alerts[0], /UNVERIFIED/);
  h.restart();
  await h.tick(deadline + 180000);
  assert.equal(h.alerts.length, 1);
});

test('complete MT5 history verifies fill and stop without TwelveData or duplicate notifications', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),fill,stop];
  await h.tick();
  await h.tick(expiry+20000);
  assert.equal(h.row().status,'loss');
  assert.equal(h.row().tracker_fill_provenance.provider,'mt5');
  assert.deepEqual(h.attempts,['mt5']);
  assert.deepEqual(h.alerts,['entry','closure']);
});

test('incomplete MT5 falls back to a complete TwelveData replay, never mixed snapshots', async () => {
  const h = harness();
  h.offers.mt5 = [fill,stop];
  h.offers.twelvedata = [bar(0),fill,stop];
  await h.tick();
  assert.equal(h.row().tracker_fill_provenance.provider,'twelvedata');
  assert.deepEqual(h.attempts,['mt5','twelvedata']);
  const split = harness();
  split.offers.mt5 = [bar(0)];
  split.offers.twelvedata = [fill,stop];
  await split.tick();
  assert.equal(split.row().status,'pending');
  assert.deepEqual(split.alerts,[]);
});

test('delayed candle recovers at +20s and persists a verified no-entry expiry', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),bar(1)];
  await h.tick();
  assert.equal(h.row().status,'pending');
  h.offers.mt5.push(bar(2));
  await h.tick(expiry+19000);
  assert.equal(h.row().status,'pending');
  await h.tick(expiry+20000);
  assert.equal(h.row().status,'expired');
  assert.deepEqual(h.alerts,['EXPIRED — NO ENTRY']);
});

test('persistent gap preserves pending One-Order status, restart does not extend grace, expiry occurs once', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),bar(1)];
  await h.tick();
  await h.tick(expiry+20000);
  await h.tick(expiry+60000);
  h.restart();
  await h.tick(expiry+179999);
  assert.equal(h.row().status,'pending');
  assert.deepEqual(h.alerts,[]);
  await h.tick(expiry+180000);
  h.restart();
  await h.tick(expiry+185000);
  assert.equal(h.row().status,'expired');
  assert.deepEqual(h.alerts,['EXPIRED — UNVERIFIED']);
});

test('verified entry is persisted before later missing candles and pinned on restart', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),fill];
  await h.tick();
  assert.equal(h.row().status,'open');
  assert.deepEqual(h.alerts,['entry']);
  h.restart();
  delete h.offers.mt5;
  h.offers.twelvedata = [fill,stop,bar(3)];
  await h.tick(expiry+minute);
  assert.equal(h.row().status,'open');
  h.offers.twelvedata.unshift(bar(0));
  await h.tick(expiry+2*minute);
  assert.equal(h.row().status,'loss');
  assert.equal(h.row().tracker_fill_provenance.provider,'mt5');
  assert.deepEqual(h.alerts,['entry','LOSS — SL HIT']);
});

test('legacy open remains unresolved until one provider independently verifies the same fill', async () => {
  const h = harness({ ...original,status:'open',filled_at:start+minute });
  h.offers.mt5 = [fill,stop];
  h.offers.twelvedata = [bar(0),bar(1),stop];
  await h.tick();
  assert.equal(h.row().tracker_fill_provenance,undefined);
  h.offers.twelvedata = [bar(0),fill,stop];
  await h.tick(expiry+minute);
  assert.equal(h.row().status,'loss');
  assert.equal(h.row().tracker_fill_provenance.provider,'twelvedata');
  assert.deepEqual(h.alerts,['closure']);
});

test('grace adds no trading time and a touched deadline candle remains ambiguous', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),bar(1),bar(2),bar(3,3543,3544,3542,3543)];
  await h.tick(expiry+60000);
  assert.deepEqual(h.alerts,['EXPIRED — NO ENTRY']);
  const partial = harness();
  partial.offers.mt5 = [bar(0),bar(1),bar(2,3543,3544,3542,3543)];
  await partial.tick(expiry+180000);
  assert.deepEqual(partial.alerts,['EXPIRED — UNVERIFIED']);
});

test('ambiguous full-bar exit is not reported as a loss or win', async () => {
  const h = harness();
  h.offers.mt5 = [bar(0),bar(1,3543,3548,3536,3543),stop];
  await h.tick();
  assert.equal(h.row().status,'open');
  assert.deepEqual(h.alerts,['entry']);
  await h.tick(expiry+minute);
  assert.equal(h.row().status,'open');
  assert.deepEqual(h.alerts,['entry']);
});

test('MT5 request caps at 1000, rejects malformed data, and shares concurrent fetches', async () => {
  const urls = [];
  const market = marketHarness(() => expiry, async url => {
    urls.push(url);
    return { ok: true, json: async () => ({ source_symbol: 'XAUUSD', price_basis: 'bid', candles: [bar(2)].map(b=>({...b,t:b.t*1000})) }) };
  }, () => assert.fail('MT5 consumed a credit'));
  const from = expiry - 1200*minute;
  const [first,second] = await Promise.all([market.trackerSnapshot('mt5',from,expiry),market.trackerSnapshot('mt5',from,expiry)]);
  assert.equal(first,second);
  assert.equal(urls.length,1);
  assert.match(urls[0], /tf=M1&n=1000&tracker=1/);
  assert.equal(market.validateTrackerCoverage(first.bars,from,expiry).ok,false);
  await market.trackerSnapshot('mt5',from,expiry);
  assert.equal(urls.length,2);
  const malformed = marketHarness(() => expiry, async () => ({ ok:true,json:async()=>({
    source_symbol:'XAUUSD', price_basis:'bid', candles:[{...bar(2), t:bar(2).t*1000+1}]
  }) }), () => assert.fail('unexpected credit'));
  await assert.rejects(malformed.trackerSnapshot('mt5',start,expiry), /timestamp/);
});

test('TwelveData fallback shares in-flight reservation, bypasses incomplete cache and obeys budget denial', async () => {
  let credits=0, requests=0, denied=false;
  const stamp = i => new Date(start+i*minute).toISOString().replace('T',' ').slice(0,19);
  const market = marketHarness(() => expiry, async () => {
    requests++;
    return { ok:true,json:async()=>({ values:[{datetime:stamp(1),open:'1',high:'2',low:'1',close:'1'}] }) };
  }, async kind => {
    assert.equal(kind,'tracker');
    credits++;
    if (denied) throw new Error('budget denied');
  });
  await Promise.all([market.trackerSnapshot('twelvedata',start,expiry),market.trackerSnapshot('twelvedata',start,expiry)]);
  assert.equal(credits,1);
  assert.equal(requests,1);
  denied=true;
  await assert.rejects(market.trackerSnapshot('twelvedata',start,expiry), /budget denied/);
  assert.equal(credits,2);
  assert.equal(requests,1);
});
