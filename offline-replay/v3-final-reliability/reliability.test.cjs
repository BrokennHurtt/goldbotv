'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const minute = 60000;
const started = Date.parse('2026-12-21T10:00:00Z');
function load(name, extras) {
  const filename = path.resolve(__dirname, '../../lib', name + '.js');
  const module = { exports: {} };
  const context = { module, __dirname:path.dirname(filename), process: { env: {} },
    console: { info() {}, log() {}, warn() {}, error() {} }, ...extras };
  context.require = id => id === './exness-xauusd-sessions'
    ? require('../../lib/exness-xauusd-sessions') : extras.require(id);
  context.global = context;
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),context,{filename});
  return module.exports;
}
function clock(state) {
  return class extends Date { constructor(...args) { super(...(args.length ? args : [state.now])); } static now() { return state.now; } };
}
const candle = (i, l = 104, h = 107) => ({t:(started+i*minute)/1000,l,h});
function providerBar(i) {
  return { datetime:new Date(started+i*minute).toISOString().slice(0,19).replace('T',' '),
    open:'104', high:'107', low:'103', close:'105' };
}
function mockMarket(state, fetch, reserve = async () => {}) {
  return load('market',{ Date:clock(state),fetch,AbortSignal,process:{env:{TWELVE_KEY:'fixture'}},
    require(name) { assert.equal(name,'./api-budget'); return { reserveTwelveCredit:reserve }; } });
}
test('a provider snapshot spanning a minute cannot promote a cached forming candle',async()=>{
  const state={now:started+minute+59000};
  let calls=0;
  const market=mockMarket(state,async()=>{
    calls++;
    state.now+=2000;
    return {ok:true,json:async()=>({values:[providerBar(1),providerBar(0)]})};
  });
  const a=await market.trackerCandles();
  const b=await market.trackerCandles();
  assert.deepEqual(a,b);
  assert.equal(a.length,1);
  assert.equal(a[0].t,started/1000);
  assert.equal(calls,1);
});
test('timeouts and 429 never use another feed or poison subsequent M1 requests',async()=>{
  const state={now:started+3*minute+1000};
  let credits=0,calls=0;
  const market=mockMarket(state,async(url)=>{
    assert.match(url,/api\.twelvedata\.com/);
    calls++;
    if(calls===1) { const e=new Error('fixture');e.name='TimeoutError';throw e; }
    if(calls===2) return {ok:false,status:429};
    return {ok:true,json:async()=>({values:[providerBar(2),providerBar(0),providerBar(1)]})};
  },async kind=>{assert.equal(kind,'tracker');credits++;});
  await assert.rejects(market.trackerCandles(),{name:'TimeoutError'});
  await assert.rejects(market.trackerCandles(),/429/);
  const a=await market.trackerCandles();
  assert.deepEqual(Array.from(a,x=>x.t),[0,1,2].map(i=>candle(i).t));
  assert.equal(calls,3);
  assert.equal(credits,3);
});
test('missing intervals are half-open, exact and grouped',()=>{
  const market=load('market',{});
  const result=market.validateTrackerCoverage([candle(0),candle(3),candle(5)],started,started+6*minute);
  assert.equal(result.missingCount,3);
  assert.deepEqual(JSON.parse(JSON.stringify(result.missing)),[
    {from:started+minute,to:started+3*minute},{from:started+4*minute,to:started+5*minute}
  ]);
});
const row={id:281,at:started,tf:'M15',src:'scan',symbol:'XAUUSD',verdict:'BUY',status:'pending',
  valid_minutes:120,entry_low:99,entry_high:101,sl:95,tp1:110};
function fixture(initial,bars,at=started+122*minute) {
  const state={now:at};
  let record=initial, quoted=0, fetches=0;
  const transitions=[];
  const store={
    async listActiveSignals(){return record?[record]:[];},
    async enqueueEntryAlert(id,filledAt,text,terminal) {
      transitions.push({type:'entry',id,filledAt,text,terminal});
      record=terminal?null:{...record,status:'open',filled_at:filledAt};
      return true;
    },
    async enqueueClosureAlert(id,patch,text) {
      transitions.push({type:'close',id,patch,text});
      record=null; return true;
    }
  };
  const market=load('market',{});
  function boot() {
    return load('tracker',{Date:clock(state),require(name){
      if(name==='./store') return store;
      assert.equal(name,'./market');
      return {validateTrackerCoverage:market.validateTrackerCoverage,
        async trackerCandles(){fetches++;return typeof bars==='function'?bars(fetches):bars;},
        async biquotePrice(){quoted++;return {bid:100,ask:101};}};
    }});
  }
  return {state,boot,transitions,fetches:()=>fetches,quotes:()=>quoted};
}
test('late missing candles cannot negate verified TP1 before the gap',async()=>{
  const f=fixture(row,[candle(0,100,104),candle(1,102,111),candle(121)]);
  await f.boot().updateOpen();
  assert.equal(f.transitions.length,1);
  assert.equal(f.transitions[0].terminal.patch.status,'win');
  assert.equal(f.transitions[0].terminal.patch.closed_at,started+minute);
});
test('gap before a suspected fill stays unverified at the existing expiry',async()=>{
  const f=fixture(row,[candle(1,100,104),candle(2,102,111)]);
  await f.boot().updateOpen();
  assert.equal(f.transitions.length,1);
  assert.match(f.transitions[0].text,/UNVERIFIED/);
  assert.equal(f.transitions[0].patch.filled_at,undefined);
});
test('after restart, verified entry and incomplete terminal history persist atomically',async()=>{
  const f=fixture(row,[candle(0,100,104),candle(1),candle(1559)],started+1561*minute);
  await f.boot().updateOpen();
  await f.boot().updateOpen();
  assert.equal(f.transitions.length,1);
  assert.equal(f.transitions[0].type,'entry');
  assert.equal(f.transitions[0].terminal.patch.filled_at,started);
  assert.match(f.transitions[0].terminal.message,/UNVERIFIED/);
});
test('pending M1 gap recovers before expiry and a concurrent poll is locked',async()=>{
  const f=fixture(row,attempt=>attempt===1?[candle(1,100,104)]:[candle(0),candle(1,100,104)],started+2*minute);
  const tracker=f.boot();
  const first=tracker.updateOpen();
  assert.equal((await tracker.updateOpen()).busy,true);
  await first;
  assert.equal(f.transitions.length,0);
  f.state.now+=minute;
  await tracker.updateOpen();
  assert.equal(f.transitions[0].type,'entry');
  assert.equal(f.transitions[0].filledAt,started+minute);
  assert.equal(f.fetches(),2);
});
test('simulated week respects 429 backoff and annotates closed-market expiry conservatively',async()=>{
  const f=fixture(row,[candle(0)],started+3*minute);
  let quotes=0;
  const state=f.state;
  const tracker=load('tracker',{Date:clock(state),require(name){
    if(name==='./store')return{async listActiveSignals(){return [row];},async enqueueClosureAlert(){return true;}};
    const market=load('market',{});
    return {validateTrackerCoverage:market.validateTrackerCoverage,async trackerCandles(){return [candle(0)];},
      async biquotePrice(){quotes++;throw Error('HTTP 429');}};
  }});
  for(let i=0;i<12;i++){state.now=started+3*minute+i*5000;await tracker.updateOpen();}
  assert.equal(quotes,1);
  state.now+=5000;
  await tracker.updateOpen();
  assert.equal(quotes,2);
  state.now=Date.parse('2026-12-26T12:00:00Z');
  for(let i=0;i<1500;i++){state.now+=5000;assert.equal((await tracker.updateOpen()).marketClosed,true);}
  assert.equal(quotes,2);
});
test('diagnostics rate limit and classify failures without returning raw provider payloads',()=>{
  const logs=[], state={now:started};
  const d=load('diagnostics',{Date:clock(state),console:{info:s=>logs.push(s)}});
  const reason=d.errorKind(new Error('429 query has secret'));
  for(let i=0;i<120;i++)d.emit('test',{reason});
  assert.equal(logs.length,60);
  assert(!logs.join('').includes('secret'));
  state.now+=minute;
  d.emit('test',{reason});
  assert.equal(logs.length,61);
});

test('strategy fallback times out and Yahoo hourly input yields only complete UTC H4 buckets',async()=>{
  const state={now:started+11*60*minute};
  const seen=[];
  const hours=[0,1,2,3,4,5,6,8,9,10];
  const market=load('market',{Date:clock(state),AbortSignal,setTimeout(fn){fn();},
    process:{env:{GOLDBOT_DIAGNOSTICS:'1'}},
    require(name){assert.equal(name,'./diagnostics');return {emit(){},errorKind(){return 'unavailable';}};},
    async fetch(url,options){
      seen.push(url);
      assert.ok(options.signal instanceof AbortSignal);
      if(!url.includes('finance.yahoo')) return {ok:false,status:503};
      assert.match(url,/interval=60m&range=1mo/);
      return {ok:true,json:async()=>({chart:{result:[{timestamp:hours.map(i=>(started+i*60*minute)/1000),
        indicators:{quote:[{open:hours.map(()=>104),high:hours.map(()=>109),low:hours.map(()=>101),close:hours.map(()=>105)}]}}]}})};
    }
  });
  const h4=await market.getCandles('XAUUSD','H4',200);
  assert.equal(h4.length,1);
  assert.equal(h4[0].t,(started+2*60*minute)/1000);
  assert.equal(h4.provider,'yahoo_xau');
  const cached=await market.getCandles('XAUUSD','H4',200);
  assert.equal(cached.provider,h4.provider);
  assert.equal(seen.filter(url=>url.includes('finance.yahoo')).length,1);
});

test('scanner survives repeated provider failures and restart across two simulated days',async()=>{
  const state={now:started};
  const timers=new Map();
  let scans=0, timerId=0;
  const diagnostics=[];
  const scanner=load('scanner',{
    Date:clock(state),process:{env:{GOLDBOT_DIAGNOSTICS:'1'}},
    setTimeout(fn,delay){timers.set(++timerId,{fn,at:state.now+delay});return timerId;},
    clearInterval(id){timers.delete(id);},
    require(name){
      const dependencies={'fs':{readFileSync:()=> '{}',writeFileSync(){}},'path':path,
        './engine':{async analyzeEngine(){
          const minuteOfDay = new Date(state.now).getUTCHours() * 60 + new Date(state.now).getUTCMinutes();
          assert(minuteOfDay < 21 * 60 + 58 || minuteOfDay >= 23 * 60 + 2,
            'Scanner must skip the winter close and close-only interval');
          scans++;
          if(scans%7===0) throw Error('provider failure secret fixture');
          return {signal:{verdict:'WAIT',rationale:'fixture'},price:3000,indicators:{atr:10}};
        }},'./card':{},'./market':{},'./store':{},'./news':{getNews:async()=>null},
        './diagnostics':{emit:(event,fields)=>diagnostics.push({event,...fields}),errorKind:()=> 'unavailable'}};
      assert.ok(Object.hasOwn(dependencies,name),name); return dependencies[name];
    }
  });
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  scanner.start();
  await settle();
  for(let i=0;i<192;i++){
    assert.equal(timers.size,1);
    const [[id,{fn,at}]]=timers;
    timers.delete(id);
    state.now=at;
    fn();
    await settle();
    if(i===95){
      scanner.stop();
      scanner.start();
      await settle();
    }
  }
  scanner.stop();
  assert.equal(timers.size,0);
  assert.equal(scans,184); // Five scheduled scans per daily break, across two breaks.
  assert.equal(diagnostics.filter(x=>x.event==='scan_failure').length,Math.floor(scans/7));
  assert(!JSON.stringify(diagnostics).includes('secret'));
  assert(diagnostics.filter(x=>x.scheduledAt!==undefined).every(x=>(x.startedAt??x.scanId)===x.scheduledAt));
});
