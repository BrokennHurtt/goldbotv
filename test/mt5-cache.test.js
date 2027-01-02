'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function market() {
  const requests = [];
  const module = { exports: {} };
  let now = 0;
  vm.runInNewContext(
    fs.readFileSync(require.resolve('../lib/market'), 'utf8') + '\nmodule.exports.mt5Candles = mt5Candles;',
    {
      module, process: { env: {} }, global: {}, AbortSignal,
      require: name => require('../lib/' + name.slice(2)),
      Date: { now: () => now },
      fetch(url) {
        const count = Number(new URL(url).searchParams.get('n'));
        return new Promise((resolve, reject) => requests.push({
          count, reject,
          complete: () => resolve({
            ok: true,
            json: async () => ({ candles: Array.from({ length: count }, (_, i) => ({
              t: (1700000000 + i * 900) * 1000, o: 10, h: 11, l: 9, c: 10
            })) })
          })
        }));
      }
    }
  );
  return { requests, advance: ms => { now += ms; }, fetch: n => module.exports.mt5Candles('M15', n) };
}

test('MT5 cache grows from 100 to 200, serves smaller slices and expires', async () => {
  const m = market();
  const small = m.fetch(100);
  m.requests[0].complete();
  assert.equal((await small).length, 100);
  const large = m.fetch(200);
  m.requests[1].complete();
  assert.equal((await large).length, 200);
  assert.equal((await m.fetch(100)).length, 100);
  assert.deepEqual(m.requests.map(r => r.count), [100, 200]);
  m.advance(1500);
  const expired = m.fetch(100);
  m.requests[2].complete();
  assert.equal((await expired).length, 100);
});

test('MT5 concurrent reads share sufficient requests and a late smaller reply cannot replace the larger cache', async () => {
  const m = market();
  const small = m.fetch(100);
  const large = m.fetch(200);
  const duplicate = m.fetch(200);
  const subset = m.fetch(150);
  assert.deepEqual(m.requests.map(r => r.count), [100, 200]);
  m.requests[1].complete();
  assert.deepEqual((await Promise.all([large, duplicate, subset])).map(b => b.length), [200, 200, 150]);
  m.requests[0].complete();
  assert.equal((await small).length, 100);
  assert.equal((await m.fetch(200)).length, 200);
  assert.equal(m.requests.length, 2);
});

test('failed MT5 requests release deduplication and do not replace the valid smaller cache', async () => {
  const m = market();
  const cached = m.fetch(100);
  m.requests[0].complete();
  await cached;
  const failed = m.fetch(200);
  const duplicate = m.fetch(200);
  const results = Promise.allSettled([failed, duplicate]);
  m.requests[1].reject(new Error('upstream unavailable'));
  assert.deepEqual((await results).map(r => r.status), ['rejected', 'rejected']);
  assert.equal((await m.fetch(100)).length, 100);
  const next = m.fetch(200);
  m.requests[2].complete();
  assert.equal((await next).length, 200);
});
