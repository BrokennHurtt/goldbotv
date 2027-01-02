'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

function load(name, context, expose = '', source = fs.readFileSync(require.resolve('../lib/' + name), 'utf8')) {
  const module = { exports: {} };
  vm.runInNewContext(source + '\n' + expose, { module, __dirname, process: { env: {} }, ...context });
  return module.exports;
}

const date = Date.parse('2026-12-21T12:00:03Z');
const spans = { M15: 900, H1: 3600, H4: 14400 };
const copied = value => JSON.parse(JSON.stringify(value));

test('engine records the actual eligible tied FVG after Variant B invalidation, raw consumed bars and stop anchor with only the intraday target changed', async () => {
  const calls = [];
  const candles = Object.fromEntries(Object.entries(spans).map(([tf, span]) => {
    const first = Math.floor(date / 1000 / span) * span - span * 200;
    const bars = Array.from({length:201},(_,i)=>({t:first+i*span,o:100,h:105,l:95,c:100,v:i}));
    Object.defineProperties(bars, {provider:{value:tf==='H4'?'twelvedata':'mt5'},
      sourceSymbol:{value:tf==='H4'?'XAU/USD':'XAUUSD'}});
    return [tf,bars];
  }));
  Object.assign(candles.M15[194], {o:108,h:110,l:106,c:108});
  Object.assign(candles.M15[196], {h:104});
  Object.assign(candles.M15[197], {o:106,h:108,l:104,c:107});
  const context = {
    Date: class extends Date { static now() { return date; } },
    require: name => ({
      './market': {getCandles: async (_s,tf,n)=>{calls.push([tf,n]);return candles[tf];}},
      './ind': {atr:()=>[10],rsi:()=>[43],adx:()=>[28],
        ema:(_x,n)=>[{9:99,20:103,21:102,50:107}[n]]},
      './smc': {fvgs:()=>[{type:'bear',low:104,high:106,i:196},{type:'bear',low:104,high:107,i:197}]}
    })[name]
  };
  const old = execFileSync('git',['show','8d1368852bcdfa91d6c9a2c39d13f67fb741afa8:lib/engine.js'],{encoding:'utf8'});
  const expected = await load('engine',context,'',old).analyzeEngine('XAUUSD','intraday',12);
  calls.length=0;
  const engine = load('engine',context);
  const actual = await engine.analyzeEngine('XAUUSD','intraday',12);
  assert.equal(actual.signal.verdict,'SELL');
  assert.equal(expected.signal.rr_tp1, 1.1);
  assert.equal(actual.signal.rr_tp1, 1.2);
  assert.equal(engine.MODES.scalp.tp1R, 1.2);
  assert.equal(engine.MODES.swing.tp1R, 2.0);
  assert.deepEqual(copied(actual), copied({
    ...expected, signal: { ...expected.signal, tp1: actual.signal.tp1, rr_tp1: 1.2 }
  }));
  const data = copied(actual.signalEvidence());
  assert.deepEqual(calls,[['M15',200],['H1',200],['H4',200]]);
  assert.deepEqual(data.inputs.frames.map(f=>[f.timeframe,f.provider,f.source_symbol,f.candles.length]),
    [['M15','mt5','XAUUSD',200],['H1','mt5','XAUUSD',200],['H4','twelvedata','XAU/USD',200]]);
  const zone = data.setup_evidence;
  assert.deepEqual([zone.low,zone.high,zone.valid,zone.touched],[104,107,true,true]);
  assert.deepEqual(zone.formation_candles,candles.M15.slice(195,198));
  assert.equal(zone.first_invalidation_candle,null);
  assert.equal(data.risk_evidence.atr,10);
  assert.equal(data.risk_evidence.unclamped_sl,data.risk_evidence.sl_anchor+1.5);
  const { raw_entry, raw_sl, raw_tp1, rr_tp1 } = data.risk_evidence;
  const mid = (raw_entry.low + raw_entry.high) / 2;
  assert.equal(rr_tp1, 1.2);
  assert.equal(raw_tp1, mid - (raw_sl - mid) * 1.2);
  assert.equal(actual.signal.tp1, Number(raw_tp1.toFixed(actual.decimals)));
  assert.ok(actual.signal.tp1 < expected.signal.tp1);

  const fixture = storeFixture([{ ok:true, text:async ()=>'42' }]);
  const scanner = load('scanner', {
    Date: context.Date,
    require: name => ({ fs: {}, path:require('node:path'), './engine':{}, './card':{},
      './market':{}, './store':fixture.store,
      './exness-xauusd-sessions': require('../lib/exness-xauusd-sessions') })[name]
  }, 'module.exports.capture = { storeRow, buildMsg };').capture;
  const m15End = (candles.M15[199].t + spans.M15) * 1000;
  const message = scanner.buildMsg(actual, actual.signal, 'LIMIT');
  assert.equal(await scanner.storeRow(actual, actual.signal, 'pending', [], null, message, m15End), 42);
  const { p_row: row, p_message: telegram } = fixture.requests[0].body;
  assert.equal(row.tp1, actual.signal.tp1);
  assert.equal(row.sl, expected.signal.stop_loss);
  assert.equal(row.valid_minutes, expected.signal.valid_minutes);
  assert.ok(telegram.includes('TP1 <code>' + row.tp1.toFixed(actual.decimals) + '</code>'));

  const { levels } = load('tracker', { require:()=>({}) }, 'module.exports.levels = lv;');
  const { project } = load('dashboard-ui', { require }, 'module.exports.project = safeSignal;');
  const shown = project({ ...row, sent:true, id:42 });
  assert.equal(shown.tp1, row.tp1);
  const ratio = (shown.tp1 - (shown.entryLow + shown.entryHigh) / 2) /
    (shown.sl - (shown.entryLow + shown.entryHigh) / 2) * -1;
  assert.equal(levels(row).rr.toFixed(2), ratio.toFixed(2));
  assert.ok(telegram.includes('R:R: 1:' + ratio.toFixed(2)));
  const legacy = { ...row, tp1:expected.signal.tp1 };
  assert.equal(project({ ...legacy, sent:true, id:41 }).tp1, expected.signal.tp1);
  assert.equal(levels(legacy).tp1, expected.signal.tp1);
});

test('V3 BPR evidence preserves both parent FVGs and the original risk result', () => {
  const bars=Array.from({length:55},(_,i)=>({t:1800000000+i*900,o:100,h:103,l:98,c:100}));
  Object.assign(bars[43],{h:101});
  Object.assign(bars[45],{l:105});
  Object.assign(bars[46],{l:104});
  Object.assign(bars[48],{h:102});
  const injected = `
    detectMss=()=>[];
    detectBpr=()=>[{setup:'BPR',side:1,zone:{lo:102,hi:104},formed:48,parentBull:45,parentBear:48,
      invalidation:102,level:102,lo:100,hi:104,quality:79}];
  `;
  const context={require:name=>require('../lib/'+name.slice(2))};
  const current=load('fvg06-v3',context,injected);
  const original=load('fvg06-v3',context,injected,
    execFileSync('git',['show','3afa1643:lib/fvg06-v3.js'],{encoding:'utf8'}));
  const out={signal:{verdict:'WAIT'},indicators:{atr:10}};
  let capture;
  const actual = current.fallback(out,bars,bars,fn=>{ capture=fn; });
  assert.equal(actual.signal.levelName,'BPR research');
  assert.deepEqual(copied(actual),copied(original.fallback(out,bars,bars)));
  const data=copied(capture());
  assert.deepEqual(data.parents,[
    {low:101,high:105,index:45,side:'bull'}, {low:102,high:104,index:48,side:'bear'}
  ]);
  assert.equal(data.risk.raw_sl,actual.signal.stop_loss);
});

function storeFixture(outcomes) {
  const log=[], requests=[], deferred=[];
  const store=load('store',{
    AbortController,
    process:{env:{SUPABASE_URL:'https://unit.invalid',SUPABASE_KEY:'fixture'}},
    require:name=>require(name),
    setImmediate: fn=>deferred.push(fn),
    setTimeout: (fn,ms)=>{if(ms===500) queueMicrotask(fn); return ms;},
    clearTimeout(){},
    console:{warn:(...parts)=>log.push(parts)},
    fetch: async (url,init)=>{
      requests.push({url,prefer:init.headers.Prefer,body:JSON.parse(init.body)});
      return outcomes.shift() ?? {ok:true,text:async()=>''};
    }
  });
  const flush=async()=>{ deferred.splice(0).forEach(fn=>fn()); await new Promise(resolve=>setImmediate(resolve)); };
  return {store,requests,log,flush};
}

test('queue is deferred and bounded; one retry uses the same idempotency key', async () => {
  const f=storeFixture([{ok:false,status:503}]);
  for(let id=1;id<=16;id++) assert.equal(f.store.queueSignalEvidence(id,()=>({schema_version:1})),true);
  assert.equal(f.store.queueSignalEvidence(17,()=>({})),false);
  assert.equal(f.requests.length,0);
  await f.flush();
  assert.equal(f.requests.length,17);
  assert.deepEqual(f.requests[0],f.requests[1]);
  assert.match(f.requests[0].url,/signal_evidence\?on_conflict=signal_id$/);
  assert.match(f.requests[0].prefer,/ignore-duplicates/);
  assert.equal(f.log.length,1);
  assert.equal(f.store.queueSignalEvidence(18,()=>({})),true);
  await f.flush();
});

test('evidence database failure occurs after signal acknowledgement and does not affect the scanner result', async () => {
  const f=storeFixture([{ok:true,text:async()=>'42'}, {ok:false,status:500}, {ok:false,status:500}]);
  const scanner=load('scanner',{__dirname:'test',console:{warn(){}},require:name=>({
    fs, path:require('node:path'),'./engine':{},'./card':{},'./market':{},'./store':f.store,
    './exness-xauusd-sessions':require('../lib/exness-xauusd-sessions')
  })[name]},'module.exports.storeRow = storeRow;');
  const signal={verdict:'SELL',entry:{low:101,high:102,type:'limit'},stop_loss:108,tp1:94,confidence:80};
  const id=await scanner.storeRow({strategy:'FVG-06 V3',symbol:'XAUUSD', tf:'M15',
    signalEvidence:()=>({risk_evidence:{atr:8},inputs:{},setup_evidence:{}})},signal,'pending',[],null,'fixture');
  assert.equal(id,42);
  assert.equal(f.requests.length,1);
  assert.match(f.requests[0].url,/enqueue_signal_notification$/);
  assert.deepEqual(Object.keys(f.requests[0].body).sort(),['p_message','p_photo','p_row']);
  await f.flush();
  assert.equal(f.requests.length,3);
  assert.equal(f.requests[1].body.signal_id,42);
  assert.deepEqual(f.requests[1].body.risk_evidence.entry,signal.entry);
  assert.equal(f.log.at(-1)[0],'[signal-evidence] write_failed');
});
