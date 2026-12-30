'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadLocal(name, overrides, expose = '') {
  const filename = path.join(__dirname, '..', 'lib', name + '.js');
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\n' + expose,
    { module, require, __dirname: path.dirname(filename), ...overrides }, { filename });
  return module.exports;
}

test('initial alert preserves persisted time and renders midnight rollover in Cambodia', async () => {
  const requests = [];
  const store = loadLocal('store', {
    process: { env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'fixture' } },
    AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push([url, JSON.parse(options.body)]);
      return { ok: true, text: async () => '42' };
    }
  });
  const row = { at: Date.parse('2026-12-16T16:30:00Z'), valid_minutes: 120, status: 'pending' };
  assert.equal(await store.enqueueSignalAlert(row, '<b>SELL LIMIT</b>', null), 42);
  const [url, request] = requests[0];
  assert.match(url, /\/rpc\/enqueue_signal_notification$/);
  assert.deepEqual(request.p_row, row);
  assert.match(request.p_message, /Signal ID: __GOLDBOT_SIGNAL_ID__/);
  assert.match(request.p_message, /16\/12\/2026.*23:30:00 UTC\+7/);
  assert.match(request.p_message, /17\/12\/2026.*01:30:00 UTC\+7/);
  assert.match(request.p_message, /<b>SELL LIMIT<\/b>/);
});

test('tracker routes first fill and same-pass LOSS to one persistent transaction', async () => {
  const calls = [];
  const store = {
    enqueueVerifiedEntryAlert(...args) { calls.push(['entry', ...args]); return true; },
    enqueueClosureAlert(...args) { calls.push(['close', ...args]); return true; }
  };
  const tracker = loadLocal('tracker', {
    require: name => name === './store' ? store : {}
  }, 'module.exports.persistTrackedPatch = persistTrackedPatch;');
  const at = Date.parse('2026-12-16T18:39:00Z');
  const row = { id: 42, status: 'pending', at: at - 900000, verdict: 'SELL', entry_low: 100, entry_high: 102, sl: 109, tp1: 90 };
  const provenance = { provider: 'mt5', source_symbol: 'XAUUSD', price_basis: 'bid', verified_through: at + 60000 };
  await tracker.persistTrackedPatch(row, { status: 'open', filled_at: at }, provenance);
  assert.equal(calls[0][0], 'entry');
  assert.match(calls[0][3], /Bot-tracked entry only/);
  assert.match(calls[0][3], /01:39:00 UTC\+7/);
  assert.equal(calls[0][4], provenance);
  assert.equal(calls[0][5], null);

  const outcome = { status: 'loss', filled_at: at, closed_at: at + 60000, result_r: -1 };
  await tracker.persistTrackedPatch(row, outcome, provenance);
  assert.equal(calls[1][0], 'entry');
  assert.equal(calls[1][5].patch, outcome);
  assert.match(calls[1][5].message, /LOSS — SL HIT/);

  await tracker.persistTrackedPatch({ ...row, status: 'open', filled_at: at }, outcome);
  await tracker.persistTrackedPatch(row, { status: 'expired', closed_at: at });
  assert.deepEqual(calls.map(call => call[0]), ['entry', 'entry', 'close', 'close']);
});

test('an already handled entry returns false and malformed RPC acknowledgement fails closed', async () => {
  let reply = 'false';
  const requests = [];
  const store = loadLocal('store', {
    process: { env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_KEY: 'fixture' } },
    AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push([url, JSON.parse(options.body)]);
      return { ok: true, text: async () => reply };
    }
  });
  assert.equal(await store.enqueueEntryAlert(42, 1797494400000, 'ENTRY HIT'), false);
  assert.match(requests[0][0], /\/rpc\/enqueue_entry_notification$/);
  assert.equal(requests[0][1].p_close_patch, null);
  assert.equal(requests[0][1].p_close_message, null);
  reply = '[]';
  await assert.rejects(store.enqueueEntryAlert(42, 1797494400000, 'ENTRY HIT'), /not confirmed/);
});
