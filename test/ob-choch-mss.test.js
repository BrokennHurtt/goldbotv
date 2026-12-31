
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const resolveLibrary = require('node:module').createRequire(path.resolve(__dirname,'../lib/fvg06-v3.js'));
const { BAR, decision } = require('../lib/ob-choch-mss');
const { fallback } = require('../lib/fvg06-v3');
const start = Date.UTC(2026,0,5,10);
const bar = (i,o,h,l,c) => ({ t:start/1000+i*900,o,h,l,c });
const bars = [105,103,101,104,108,106,105,103,107,111,108,107,106]
  .map((p,i)=>bar(i,p,p+.1,p-.1,p))
  .concat(bar(13,106,106.2,101,102),
    [100,99,100,103,102,101].map((p,i)=>i===3
      ? bar(i+14,102.8,103.1,102.7,103) : bar(i+14,p,p+.1,p-.1,p)),
    bar(20,102,102.1,94.8,95));
const at = start+21*BAR;
const coverage = {segmentStart:start,verifiedThrough:at};
const mirror = rows => rows.map(b=>({...b,o:220-b.o,h:220-b.l,l:220-b.h,c:220-b.c}));
const h1 = Array.from({length:200},(_,i)=>({c:400-i}));
const wait = {tf:'M15',symbol:'XAUUSD',at,signal:{verdict:'WAIT',tp2:0},indicators:{atr:2}};

test('Original C waits for distinct MSS, mirrors geometry and uses only closed candles', () => {
  assert.equal(decision(bars,-1,start+14*BAR,{...coverage,verifiedThrough:start+14*BAR}),null);
  const sell = decision(bars,-1,at,coverage);
  assert.equal(sell.entry,102.7);
  assert.ok(Math.abs(sell.sl-103.2)<1e-10);
  assert.equal(sell.tp1,sell.entry-1.2*(sell.sl-sell.entry));
  assert.equal(sell.chochAt,start+14*BAR);
  assert.equal(sell.mssAt,at);
  assert.notEqual(sell.chochAt,sell.mssAt);
  const buy = decision(mirror(bars),1,at,coverage);
  assert.ok(Math.abs(buy.tp1-(220-sell.tp1))<1e-10);
  assert.deepEqual(decision([...bars,bar(21,100,200,80,199)],-1,at,coverage),sell);
  assert.deepEqual(decision(bars,-1,at,coverage),sell,'restart replays the same trigger identity');
  assert.equal(decision(bars,1,at,coverage),null);
});

test('Original C fails closed without complete, contiguous proof and skips stale MSS', () => {
  assert.equal(decision(bars,-1,at),null);
  assert.equal(decision(bars,-1,at,{...coverage,verifiedThrough:at-1}),null);
  assert.equal(decision(bars.slice(1),-1,at,coverage),null);
  assert.equal(decision(bars.filter((_,i)=>i!==15),-1,at,coverage),null);
  assert.equal(decision(bars,-1,at+BAR,{...coverage,verifiedThrough:at+BAR}),null);
  const weak = [...bars.slice(0,-1),bar(20,99,101,96,97)];
  assert.equal(decision(weak,-1,at,coverage),null);
});

test('live fallback requires explicit synchronous execution admission and emits only TP1', () => {
  const legacy=fallback(wait,bars,h1);
  assert.deepEqual(fallback(wait,bars,h1,undefined,{}),legacy);
  assert.equal(fallback(wait,bars,h1,undefined,{continuity:coverage,verify:()=>false}).signal.verdict,'WAIT');
  assert.equal(fallback(wait,bars,h1,undefined,{continuity:coverage,verify:async()=>true}).signal.verdict,'WAIT');
  let evidence;
  const out=fallback(wait,bars,h1,build=>{evidence=build();},{continuity:coverage,verify:()=>true});
  assert.equal(out.signal.verdict,'SELL');
  assert.equal(out.signal.levelName,'OB-CHoCH-MSS');
  assert.equal(out.signal.tp2,undefined);
  assert.equal(out.signal.rr_tp1,1.2);
  assert.equal(out.signal.valid_until,at+7200000);
  assert.equal(evidence.structure.mss_at,at);
  assert.equal(evidence.zone.low,out.signal.entry.low);
  assert.equal(fallback({...wait,tf:'M5'},bars,h1,undefined,{continuity:coverage,verify:()=>true}).signal.verdict,'WAIT');
});

test('certified priority preserves FVG-06 and MSS geometry and inserts Original C before BPR', () => {
  const scripts = fs.readFileSync(path.join(__dirname,'../lib/fvg06-v3.js'),'utf8');
  const fake = kind=>({setup:kind,side:-1,zone:{lo:101,hi:102},lo:101,hi:102,
    invalidation:103,formed:2,level:101.5,quality:kind==='MSS'?60:95,parentBull:2,parentBear:2});
  // Isolate arbitration from pattern construction, covered by the separate strategy fixtures.
  const instrumented=scripts.replace(
    'const mss = bars.length >= 50 && context.length >= 50',
    'const mss = selectedMss ?? (bars.length >= 50 && context.length >= 50'
  ).replace('? detectMss(bars, volatility, h1Trend, pivots) : [];',
    '? detectMss(bars, volatility, h1Trend, pivots) : []);'
  ).replace('const bpr = detectBpr(bars, volatility, h1Trend);','const bpr = selectedBpr;');
  const run=(mss,bpr)=>{
    const module={exports:{}};
    vm.compileFunction(instrumented,['require','module','selectedMss','selectedBpr'])(resolveLibrary,module,mss,bpr);
    return module.exports.fallback;
  };
  const admission={continuity:coverage,verify:()=>true};
  const top={...wait,signal:{verdict:'BUY',levelName:'bull FVG'}};
  assert.equal(run([fake('MSS')],[fake('BPR')])(top,bars,h1,null,admission),top);
  const mss = run([fake('MSS')],[])(wait,bars,h1).signal;
  assert.equal(mss.levelName,'MSS research');
  assert.deepEqual(run([fake('MSS')],[fake('BPR')])(wait,bars,h1,null,admission).signal,mss);
  assert.equal(run([],[fake('BPR')])(wait,bars,h1,null,admission).signal.levelName,'OB-CHoCH-MSS');
  assert.equal(run([],[fake('BPR')])(wait,bars,h1).signal.levelName,'BPR research');
});
