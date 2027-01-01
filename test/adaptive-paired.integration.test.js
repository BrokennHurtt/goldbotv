'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');

const now=Date.UTC(2026,11,30,12,12,12);
const spans={H4:14400000,H1:3600000,M15:900000,M5:300000};
const filename=path.resolve(__dirname,'../lib/analyze.js');
const pair={source:'exness_ws',symbol:'XAUUSD',sourceAt:now-100,bid:105,ask:105.2};
const stamp=new Date(Math.floor(now/spans.M15)*spans.M15-spans.M15).toISOString();
const plan=(verdict,side,order_type,entry_low,entry_high,stop_loss,tp1)=>({
  verdict,rationale:'Fixture',market_regime:'range',invalidation:'Fixture',
  evidence:[{tf:'M15',timestamp:stamp,concept:'SMC',description:'Fixture'}],
  trade_plan:{side,order_type,entry_low,entry_high,stop_loss,tp1,valid_minutes:60}
});
const decisions=[
  plan('BUY','BUY','MARKET_REFERENCE',105,105.3,103,108),
  plan('SELL','SELL','MARKET_REFERENCE',104.9,105.1,107,102),
  plan('WAIT','BUY','LIMIT',103,104,102,108),
  plan('WAIT','SELL','LIMIT',106,107,109,103),
  {verdict:'WAIT',rationale:'Fixture',market_regime:'range',evidence:[],trade_plan:null}
];
function setup({signal=decisions[0],quotes=[pair,pair],status=200,badBars=false}={}){
  const module={exports:{}}, requests=[], frames=[];
  const actualRequire=require('node:module').createRequire(filename);
  const market={getAdaptiveCandles:async tf=>{
    frames.push(tf);
    const span=spans[tf], boundary=Math.floor(now/span)*span;
    return Array.from({length:64},(_,i)=>({
      t:boundary-(63-i)*span,o:105,h:106,l:104,c:105
    })).map((r,i)=>badBars&&i===5?{...r,h:103}:r);
  }};
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  const context={module,process:{env:{FABLE_KEY:'fixture'}},Date:Clock,
    AbortController,AbortSignal,setTimeout,clearTimeout,console:{log(){},warn(){},error(){}},
    require:id=>id==='./market'?market:actualRequire(id),
    fetch:async(url,options)=>{
      requests.push({url,options});
      if(url.endsWith('/price/paired')){
        const q=quotes.shift();
        return new Response(JSON.stringify(q??{}),{status:q?200:503});
      }
      assert.match(url,/\/v1\/messages$/);
      return new Response(JSON.stringify({id:'fixture',model:'claude-opus-5-6',
        stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(signal)}]}),{status});
    }};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),context,{filename});
  return {run:(symbol='XAUUSD')=>module.exports.analyzeAdaptive(symbol),requests,frames};
}

for(const signal of decisions){
  test('adaptive '+signal.verdict+'/'+(signal.trade_plan?.order_type??'no plan'),async()=>{
    const a=setup({signal});
    const result=await a.run();
    assert.equal(result.signal.verdict,signal.verdict);
    assert.deepEqual(a.frames,['H4','H1','M15','M5']);
    assert.equal(a.requests.length,3);
    const request=JSON.parse(a.requests[1].options.body);
    assert.equal(request.model,'claude-opus-5-6');
    assert.ok(!Object.hasOwn(request,'thinking')&&!Object.hasOwn(request,'output_config'));
    const snapshot=JSON.parse(request.messages[0].content[1].text);
    assert.deepEqual(Object.keys(snapshot).sort(),['candles','quote','snapshot_at','symbol']);
    for(const [frame,bars] of Object.entries(snapshot.candles)){
      assert.equal(bars.length,63);
      assert.ok(bars.every(c=>c[0]*1000+spans[frame]<=now));
      assert.deepEqual(bars.at(-1),[Math.floor(now/spans[frame])*spans[frame]/1000-spans[frame]/1000,105,106,104,105]);
      const verbose=JSON.stringify(bars.map(([t,o,h,l,c])=>({timestamp:new Date(t*1000).toISOString(),o,h,l,c})));
      assert.ok(Buffer.byteLength(JSON.stringify(bars))<Buffer.byteLength(verbose)*0.55);
    }
  });
}

test('stale or mixed quote, bad candle, or other symbol does not call the gateway',async()=>{
  for(const [opts,symbol,code] of [
    [{quotes:[{...pair,sourceAt:now-20001}]},'XAUUSD','MARKET_DATA_STALE'],
    [{quotes:[{...pair,source:'legacy'}]},'XAUUSD','MARKET_DATA_UNAVAILABLE'],
    [{badBars:true},'XAUUSD','MARKET_DATA_STALE'],
    [{},'XAGUSD','MARKET_DATA_UNAVAILABLE']
  ]){
    const a=setup(opts);
    await assert.rejects(a.run(symbol),{code});
    assert.ok(a.requests.every(r=>r.url.endsWith('/price/paired')));
  }
});

test('freshness and geometry are revalidated after response without another paid call',async()=>{
  for(const [refreshed,code] of [
    [{...pair,sourceAt:now-20001},'MARKET_DATA_STALE'],
    [{...pair,bid:106,ask:106.2},'AI_INVALID_RESPONSE']
  ]){
    const a=setup({quotes:[pair,refreshed]});
    await assert.rejects(a.run(),{code});
    assert.equal(a.requests.filter(r=>r.url.endsWith('/v1/messages')).length,1);
  }
});

test('fabricated evidence and upstream errors fail without automatic retry',async()=>{
  for(const [opts,code] of [
    [{signal:{...decisions[0],evidence:[{...decisions[0].evidence[0],timestamp:'2026-12-30T00:00:12Z'}]}},'AI_INVALID_RESPONSE'],
    [{status:429},'AI_QUOTA'],
    [{status:503},'AI_PROVIDER_UNAVAILABLE']
  ]){
    const a=setup(opts);
    await assert.rejects(a.run(),{code});
    assert.equal(a.requests.filter(r=>r.url.endsWith('/v1/messages')).length,1);
  }
});

test('limit boundary equality is rejected on both executable quote sides',async()=>{
  for(const signal of [
    {...decisions[2],trade_plan:{...decisions[2].trade_plan,entry_high:pair.ask}},
    {...decisions[3],trade_plan:{...decisions[3].trade_plan,entry_low:pair.bid}}
  ]) {
    const a=setup({signal});
    await assert.rejects(a.run(),{code:'AI_INVALID_RESPONSE'});
    assert.equal(a.requests.filter(r=>r.url.endsWith('/v1/messages')).length,1);
  }
});

test('in-flight duplicate IDs and post-charge failure cooldown prevent extra generation',async()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../server.js'),'utf8');
  const slice=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
  const code=slice('function beginAnalysis','function sendAnalysis')+
    slice('async function websiteAnalysis','const TF_MAP')+'\nwebsiteAnalysis';
  let time=100000, calls=0, reject;
  const paid=new Promise((_,r)=>{reject=r;});
  const failure=Object.assign(new Error('Rejected'),{code:'AI_INVALID_RESPONSE',billingUncertain:true});
  const run=vm.runInNewContext(code,{
    Date:class extends Date{static now(){return time;}},
    process:{env:{WEBSITE_AI_ADAPTIVE:'1'}},console:{log(){}},
    require:()=>({analyzeAdaptive:()=>++calls===1?paid:Promise.resolve({signal:{verdict:'WAIT'}})}),
    ANALYSIS_IN_FLIGHT:new Map(),ANALYSIS_RECEIPTS:new Map(),ADAPTIVE_FAILURES:new Map(),
    ADAPTIVE_FAILURE_COOLDOWN_MS:30000, MAX_ANALYSIS_RECEIPTS:2048,ANALYSIS_RECEIPT_MS:86400000,
    CACHE:new Map(),DAILY_CAP:10,callsToday:0,dayStamp:'',
    analysisRequestId:s=>s,ANALYSIS_ERRORS:{AI_INVALID_RESPONSE:[502]},
    analysisError:(code,billingUncertain)=>({status:502,payload:{code,billingUncertain}}),
    sendAnalysis:(_,id,out,reuse)=>({id,out,reuse}),historicalReceipt:v=>v
  });
  const req=id=>({url:'/api/analyze?force=1',headers:{'x-analysis-request-id':id}});
  const a=run(req('first'),{},'XAUUSD'),b=run(req('second'),{},'XAUUSD');
  reject(failure);
  assert.equal((await a).reuse,'new');
  assert.equal((await b).reuse,'in-flight');
  assert.equal((await run(req('third'),{},'XAUUSD')).reuse,'failure-cooldown');
  assert.equal((await run(req('first'),{},'XAUUSD')).reuse,'receipt');
  assert.equal(calls,1);
  time+=30000;
  assert.equal((await run(req('fourth'),{},'XAUUSD')).reuse,'new');
  assert.equal(calls,2);
});
