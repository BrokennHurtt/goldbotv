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

test('the four scanner strategies share persisted ID, prices, TP1, R:R and expiry across Telegram stages', async () => {
  const levels = [['bull FVG','FVG-06'],['MSS research','MSS + FVG'],
    ['OB-CHoCH-MSS','OB-CHoCH-MSS'],['BPR research','BPR']];
  const at = Date.parse('2026-12-16T18:39:00Z');
  const clock = class extends Date { static now() { return at; } };
  const resolveLibrary = require('node:module').createRequire(path.join(__dirname,'../lib/scanner.js'));
  const { createDashboard } = require('../lib/dashboard-ui');
  for (const [i,[levelName,strategy]] of levels.entries()) {
    const id = 100+i;
    const requests = [];
    const db = loadLocal('store', {
      process:{env:{SUPABASE_URL:'https://example.invalid',SUPABASE_KEY:'fixture'}},
      AbortController,setTimeout,clearTimeout,
      async fetch(url, opts) {
        const data=JSON.parse(opts.body);
        requests.push({url,data});
        return {ok:true,text:async()=>url.endsWith('enqueue_signal_notification')?String(id):'true'};
      }
    });
    const scanner=loadLocal('scanner',{
      Date:clock,process:{env:{FVG06_V3_ENABLED:'1'}},
      require:name=>name==='./store'?db:resolveLibrary(name)
    },'module.exports.storeRow = storeRow; module.exports.buildMsg = buildMsg;');
    const tracker=loadLocal('tracker',{
      Date:clock,require:name=>name==='./store'?db:{}
    },'module.exports.persistTrackedPatch = persistTrackedPatch;');
    const signal={verdict:'BUY',entry:{low:3511.013,high:3511.013,type:'limit'},
      stop_loss:3501.013,tp1:3523.013,valid_minutes:120,levelName,
      ...(strategy==='OB-CHoCH-MSS'?{obSetup:{}}:{})};
    const out={signal,symbol:'XAUUSD',tf:'M15',strategy:'FVG-06 V3',decimals:3};
    assert.equal(await scanner.storeRow(out,signal,'pending',[],null,scanner.buildMsg(out,signal,'LIMIT')),id);
    const issued=requests[0].data;
    assert.match(issued.p_message,new RegExp('Strategy: '+strategy.replace('+','\\+')));
    assert.match(issued.p_message,/Signal ID: __GOLDBOT_SIGNAL_ID__/);
    assert.match(issued.p_message,/Valid Until \/ Entry Deadline/);
    assert.match(issued.p_message,/R:R: 1:1\.20/);
    assert.doesNotMatch(issued.p_message,/TP2/);
    const row={...issued.p_row,id,sent:true};
    assert.deepEqual([row.entry_low,row.sl,row.tp1],[signal.entry.low,signal.stop_loss,signal.tp1]);
    if(strategy==='OB-CHoCH-MSS')assert.equal(row.has_ob,true);

    const dashboard=createDashboard({ now:()=>at,listSince:async()=>[row] });
    let json;
    await dashboard({method:'GET',socket:{remoteAddress:'test'}},
      {writeHead(){},end(body){json=JSON.parse(body)}},new URL('http://localhost/api/dashboard/signals'));
    assert.equal(json.signals[0].id,id);
    assert.equal(json.signals[0].strategy,strategy);
    assert.deepEqual([json.signals[0].entryLow,json.signals[0].sl,json.signals[0].tp1],
      [row.entry_low,row.sl,row.tp1]);
    assert.equal(json.signals[0].expiresAt,at+7200000);

    const provenance={provider:'fixture',source_symbol:'XAUUSD',price_basis:'bid',verified_through:at+60000};
    await tracker.persistTrackedPatch(row,{status:'open',filled_at:at},provenance);
    for(const status of ['win','loss','expired']) {
      await tracker.persistTrackedPatch({...row,status:'open',filled_at:at},
        {status,closed_at:at+60000,result_r:status==='win'?1.2:status==='loss'?-1:null});
    }
    assert.equal(requests.length,5,'one enqueue RPC per lifecycle event');
    for(const request of requests.slice(1)) {
      assert.equal(request.data.p_id,id);
      assert.match(request.data.p_message,new RegExp('Signal #'+id));
      assert.match(request.data.p_message,new RegExp('Strategy: '+strategy.replace('+','\\+')));
      for(const value of [row.entry_low,row.sl,row.tp1]) assert.ok(request.data.p_message.includes(String(value)));
      assert.match(request.data.p_message,/R:R: 1:1\.20/);
      assert.match(request.data.p_message,/Entry deadline/);
      assert.doesNotMatch(request.data.p_message,/TP2/);
    }
  }
});
