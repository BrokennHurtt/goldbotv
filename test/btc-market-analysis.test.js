'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const {createBtcMarket}=require('../lib/btc-market');
const {validateBtcSignal}=require('../lib/btc-analysis');
const epoch=Date.UTC(2027,0,2,12,2); // Saturday.
const { frames: feedFrames } = require('../lib/btc-market');
const frames=Object.fromEntries(Object.entries(feedFrames).map(([tf,[,span]])=>[tf,span]));
const plan={symbol:'BTCUSDT',verdict:'BUY',rationale:'Breakout retest',market_regime:'trend',
 evidence:[{tf:'H1',timestamp:'2027-01-02T11:00:00.000Z',concept:'BOS',description:'Break above range'}],
 invalidation:'Below structural low',
 trade_plan:{side:'BUY',order_type:'MARKET_REFERENCE',valid_minutes:60,entry_low:98990,entry_high:99010,stop_loss:98000,tp1:100200}};
const quote={symbol:'BTCUSDT',bid:99000,ask:99000.01,at:epoch-500};

function data(span, at=epoch) {
 return Array.from({length:100},(_,i)=>{
  const t=Math.floor(at/span)*span-(99-i)*span;
  const o=98000+i*10;
  return [t,String(o),String(o+12),String(o-2),String(o+5),'5',t+span-1];
 });
}

test('Saturday BTC quotes and native OHLCV are symbol-scoped and single flight',async()=>{
 const asks=[];
 const m=createBtcMarket({now:()=>epoch,fetchData:async url=>{
  asks.push(url);
  return new Response(JSON.stringify(url.includes('ticker/24hr')
   ? {symbol:'BTCUSDT',bidPrice:'99000',askPrice:'99000.01',closeTime:epoch-500}
   : data(url.includes('interval=15m')?frames.M15:frames.H1)));
 }});
 const [a,b]=await Promise.all([m.quote(),m.quote()]);
 assert.deepEqual(a,b);
 assert.equal(a.marketState,'open');
 assert.equal(a.ask-a.bid>0,true);
 await Promise.all([m.candles('M15'),m.candles('H1'),m.candles('M15')]);
 assert.equal(asks.length,3);
 assert.ok(asks.every(x=>new URL(x).hostname==='data-api.binance.vision'&&x.includes('symbol=BTCUSDT')));
 await assert.rejects(m.candles('H2'),/Unsupported/);
});
test('rate limit is shared across keys, and recovery rejects malformed or gapped candles',async()=>{
 let now=epoch, attempts=0;
 const m=createBtcMarket({now:()=>now,fetchData:async()=>{
  attempts++;
  if(attempts===1)return new Response('',{status:429,headers:{'Retry-After':'35'}});
  if(attempts===2){const rows=data(frames.M15,now);rows.splice(50,1);return new Response(JSON.stringify(rows));}
  return new Response(JSON.stringify(data(frames.M15,now)));
 }});
 await assert.rejects(m.quote(),/unavailable/);
 await assert.rejects(m.candles('M15'),/backoff/);
 assert.equal(attempts,1);
 now+=35000;
 await assert.rejects(m.candles('M15'),/Invalid BTC candle/);
 now+=5000;
 assert.equal((await m.candles('M15')).length,100);
});
test('BTC shares Gold Adaptive qualification on normalized BUY, SELL and WAIT evidence',()=>{
 const { validateContext }=require('../lib/ai-adaptive');
 const market={symbol:'BTCUSDT',quote,candles:{H1:[{at:Date.parse(plan.evidence[0].timestamp)}]}};
 const sell={...plan,verdict:'SELL',trade_plan:{...plan.trade_plan,side:'SELL',stop_loss:100000,tp1:97800}};
 const wait={...plan,verdict:'WAIT',trade_plan:null};
 const pending={...plan,verdict:'WAIT',trade_plan:{...plan.trade_plan,order_type:'LIMIT',entry_low:98500,entry_high:98600}};
 for(const raw of [plan,sell,wait,pending]){
  const {symbol,...gold}=raw;
  const expected=validateContext(gold,market);
  assert.equal(expected.valid,true);
  const btc=validateBtcSignal(raw,market);
  assert.ok(btc);
  assert.equal(btc.rr,expected.rr);
 }
 for(const raw of [
  {...plan,confidence:90},
  {...plan,evidence:[{...plan.evidence[0],timestamp:'2027-01-02T12:00:00.000Z'}]},
  {...plan,trade_plan:{...plan.trade_plan,tp2:101000}},
  {...plan,trade_plan:{...plan.trade_plan,entry_high:99000}},
 ]){
  assert.equal(validateContext(raw,market).valid,false);
  assert.equal(validateBtcSignal(raw,market),null);
 }
 assert.equal(validateBtcSignal({...plan,symbol:'XAUUSD'},market),null);
 assert.equal(validateBtcSignal(plan,{...market,quote:{...quote,symbol:'XAUUSD'}}),null);
 assert.equal(validateBtcSignal({...plan,trade_plan:{...plan.trade_plan,entry_low:98990.001}},market),null);
});
function analyze({ reply=plan, stale=false, failStatus=200, reprice=false, abort=false }={}) {
 const filename=require.resolve('../lib/analyze');
 const module={exports:{}};
 let requests=[],quotes=0;
 const actual=require('node:module').createRequire(filename);
 class Clock extends Date { static now(){return epoch;} }
 const btc={SYMBOL:'BTCUSDT',frames:feedFrames,quote:async()=>{
  quotes++;
  return reprice&&quotes>=2?{...quote,ask:97900,bid:97899}:quote;
 },candles:async tf=>data(frames[tf],epoch-(stale?2*frames[tf]:0)).map(([t,o,h,l,c,v])=>({t:t/1000,o:+o,h:+h,l:+l,c:+c,v:+v}))};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
  module, process:{env:{FABLE_KEY:'fixture',WEBSITE_AI_ADAPTIVE:'1'}},
  Date:Clock, AbortController, AbortSignal, setTimeout:abort ? fn=>setTimeout(fn,5) : setTimeout,clearTimeout,
  console:{log(){},warn(){}}, require:id=>id==='./btc-market'?btc:actual(id),
  fetch:async(url,opts)=>{
   requests.push({url,opts});
   if(abort) return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(new Error('aborted'))));
   return new Response(JSON.stringify({model:'claude-opus-5-6',stop_reason:'end_turn',
    content:[{type:'text',text:JSON.stringify(reply)}]}),{status:failStatus});
  }
 },{filename});
 return {run:()=>module.exports.analyzeBtc({requestId:'fixture'}),requests};
}
test('manual BTC request carries only closed BTC H4/H1/M15/M5, existing configured model and no paid retry',async()=>{
 const a=analyze();
 const result=await a.run();
 assert.equal(result.symbol,'BTCUSDT');
 assert.equal(result.signal.verdict,'BUY');
 assert.equal(a.requests.length,1);
 const payload=JSON.parse(a.requests[0].opts.body);
 assert.equal(payload.model,'claude-opus-5-6');
 const input=JSON.parse(payload.messages[0].content[1].text);
 assert.equal(input.symbol,'BTCUSDT');
 assert.deepEqual(Object.keys(input.candles).sort(),['H1','H4','M15','M5']);
 assert.doesNotMatch(JSON.stringify(payload), /XAUUSD|Exness|spot gold/i);
 assert.ok(Object.entries(input.candles).every(([frame,rows])=>rows.every(c=>c[0]*1000+frames[frame]<=epoch)));
 for(const [opts,code,count] of [
  [{stale:true},'MARKET_DATA_STALE',0],
  [{reply:'malformed'},'AI_INVALID_RESPONSE',1],
  [{reply:{...plan,symbol:'XAUUSD'}},'AI_INVALID_RESPONSE',1],
  [{failStatus:429},'AI_QUOTA',1], [{reprice:true},'AI_INVALID_RESPONSE',1], [{abort:true},'AI_TIMEOUT',1]
 ]){
  const testCase=analyze(opts);
  await assert.rejects(testCase.run(),{code});
  assert.equal(testCase.requests.length,count);
 }
});



const failedPaidReply = {
  "verdict": "WAIT",
  "rationale": "The H1/M15 structure turned bullish after the 15:00 sweep to 46100.01 and displacement to 47700.00, and the current move is a retracement of that impulse. However, M15 and M5 still show lower highs and lower lows, and the latest M15 closed near its low, so an immediate market entry is not justified. A BUY LIMIT is placed at 46910-46970, around the 50% retracement of 46100.01-47700.00 and the 78.6% retracement of 46711.25-47700.00. Stop 46680 sits below the 46695.43/46711.25 higher-low cluster; TP1 47520 is below the 47600 supply area and 47700 high. H4 remains in a broader downtrend, so this is a countertrend rebound requiring the limit fill and preservation of the higher-low structure.",
  "market_regime": "H4 downtrend with high-volatility capitulation sweep; H1/M15 bullish rebound now in an M5/M15 corrective pullback.",
  "evidence": [
    {
      "tf": "H4",
      "concept": "liquidity sweep and reclaim",
      "timestamp": "2027-01-02T12:00:00Z",
      "description": "Candle swept the 08:00 low at 46732.33 to 46100.01 and closed at 46929.09, back above the swept level but below its 47173.46 open."
    },
    {
      "tf": "H1",
      "concept": "displacement after sweep",
      "timestamp": "2027-01-02T15:00:00Z",
      "description": "Large range 46100.01-47216.34 closed at 46929.09 above the 46686.82 open after reclaiming the breakdown."
    },
    {
      "tf": "H1",
      "concept": "higher low",
      "timestamp": "2027-01-02T16:00:00Z",
      "description": "Pullback held 46695.43, above the 46100.01 sweep low, before the next expansion."
    },
    {
      "tf": "H1",
      "concept": "bullish displacement and BOS",
      "timestamp": "2027-01-02T17:00:00Z",
      "description": "Rallied from 46711.25 to 47590.99 and closed at 47213.75, clearing prior H1 highs near 47307.20; the 18:00 candle reached 47700.00."
    },
    {
      "tf": "M15",
      "concept": "bearish pullback break",
      "timestamp": "2027-01-02T19:15:00Z",
      "description": "Closed at 47130.24 near its 47081.34 low, breaking the prior M15 candle low at 47200.00 with no bullish reclaim yet."
    },
    {
      "tf": "M5",
      "concept": "lower highs and lower lows",
      "timestamp": "2027-01-02T19:20:00Z",
      "description": "After the 18:15 high at 47700.00, M5 printed successively lower highs and fell to 47081.34 before a weak close at 47092.33."
    }
  ],
  "invalidation": "H1 close below 46695.43 would invalidate the bullish higher-low structure; the limit order is cancelled if unfilled within 60 minutes.",
  "trade_plan": {
    "order_type": "LIMIT",
    "side": "BUY",
    "entry_low": 46910,
    "entry_high": 46970,
    "stop_loss": 46680,
    "tp1": 47520,
    "valid_minutes": 60
  }
};
test('BTC schema requires the symbol and the captured response fails closed without it',async()=>{
 const {SCHEMA}=require('../lib/ai-knowledge');
 assert.equal(Object.hasOwn(failedPaidReply,'symbol'),false);
 for (const reply of [failedPaidReply,{...failedPaidReply,symbol:'XAUUSD'}]){
  const replay=analyze({reply});
  await assert.rejects(replay.run(),{code:'AI_INVALID_RESPONSE'});
  assert.equal(replay.requests.length,1);
  const {system}=JSON.parse(replay.requests[0].opts.body);
  const schema=system.slice(system.lastIndexOf('Return exactly one JSON object with:')).trimEnd();
  assert.match(schema, /^Return exactly one JSON object with:\s*\{\s*"symbol": "BTCUSDT",/);
  assert.equal(schema.replace(/^  "symbol": "BTCUSDT",\r?\n/m,''),SCHEMA.trim());
 }
 assert.equal(Object.hasOwn(failedPaidReply,'symbol'),false);
});
test('BTC pipeline accepts valid SELL, WAIT and both WAIT LIMIT sides',async()=>{
 const sell={...plan,verdict:'SELL',trade_plan:{...plan.trade_plan,side:'SELL',stop_loss:100000,tp1:97800}};
 const wait={...plan,verdict:'WAIT',trade_plan:null};
 const buyLimit={...wait,trade_plan:{...plan.trade_plan,order_type:'LIMIT',entry_low:98500,entry_high:98600}};
 const sellLimit={...wait,trade_plan:{...sell.trade_plan,order_type:'LIMIT',entry_low:99200,entry_high:99300}};
 for(const reply of [sell,wait,buyLimit,sellLimit]){
  const replay=analyze({reply});
  assert.deepEqual(JSON.parse(JSON.stringify((await replay.run()).signal)),reply);
  assert.equal(replay.requests.length,1);
 }
});