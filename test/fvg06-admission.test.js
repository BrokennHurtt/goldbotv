'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const vm=require('node:vm');
const t=Date.parse('2026-12-29T12:00:00Z');
const M15=900000;
const calendar=require('../lib/exness-xauusd-sessions');
const scannerSource=fs.readFileSync(require.resolve('../lib/scanner'),'utf8');
function harness(){
 let now=t+3000, profile='fvg', bid=102, busy=false, eligible=-1, cardCount=0;
 const records=[], observations=[];
 const module={exports:{}};
 class Clock extends Date {
  constructor(...args){super(...(args.length?args:[now]));}
  static now(){return now;}
 }
 const deps={
  fs:{readFileSync:()=> '{}',writeFileSync(){}},path,
  './engine':{async analyzeEngine(){
   const end=now-now%M15;
   return {at:now, symbol:'XAUUSD',strategy:'FVG-06 V3',tf:'M15',price:bid,decimals:2,closedEntryEnd:end,
    indicators:{atr:3},signal:{verdict:profile==='wait'?'WAIT':'BUY',entry:{low:100,high:101,type:'limit'},
     stop_loss:96,tp1:105.90,level:profile==='fallback'?101:100,valid_minutes:120,
     levelName:profile==='fallback'?'MSS research':'bull FVG'},
    signalEvidence:()=>({inputs:{frames:[{timeframe:'M15',candles:[{t:(end-M15)/1000}]}]},risk_evidence:{}})};
  }},
  './market':{getCandles:async()=>[]},'./card':{makeCard:async()=>{cardCount++;}},'./news':{getNews:async()=>null},
  './exness-xauusd-sessions':calendar,
  './store':{
   listActiveSignals:async()=>busy?[{id:1,src:'scan',status:'open'}]:[],
   async observeFvgAdmission(bar,fingerprint){observations.push({bar,fingerprint});return eligible;},
   async enqueueSignalAlert(row,_msg,_photo,info){records.push({row,info});return records.length;}
  }
 };
 vm.runInNewContext(scannerSource+'\nmodule.exports.test = { scanCore, fvgFingerprint };',
  { module,__dirname,Date:Clock,Buffer,process:{env:{}},console,require(name){assert.ok(deps[name],name);return deps[name];} });
 return { ...module.exports.test,records,observations,cards:()=>cardCount,
  step(){now+=M15;}, setNow(v){now=v;}, profile(v){profile=v;}, busy(v){busy=v;}, eligible(v){eligible=v;}, bid(v){bid=v;} };
}
test('no cooldown for new FVG episodes, no duplicate gives the legacy NOW path a route',async()=>{
 const h=harness();
 assert.equal((await h.scanCore()).action,'alert');
 assert.deepEqual(Array.from(h.records[0].info.fingerprint),['BUY',10000,10100,9600,10590]);
 h.step();h.bid(100.50);h.eligible(0);
 assert.equal((await h.scanCore()).action,'none');
 assert.equal(h.records.length,1);
 assert.equal(h.cards(),1);
 h.step();h.profile('wait');
 await h.scanCore();
 assert.equal(h.observations.at(-1).fingerprint,null);
 h.step();h.profile('fvg');h.eligible(-1);
 assert.equal((await h.scanCore()).action,'alert'); // Less than an hour since previous FVG.
 assert.ok(h.records.every(x=>x.row.status==='pending'&&x.row.filled_at===null));
 h.step();h.profile('fallback');
 assert.equal((await h.scanCore()).action,'skipped'); // Fallback's legacy cooldown still applies.
 assert.equal(h.records.length,2);
});
test('busy candidate records its episode before returning and does not invoke publication',async()=>{
 const h=harness();
 h.busy(true); await h.scanCore();
 assert.deepEqual(Array.from(h.observations[0].fingerprint),['BUY',10000,10100,9600,10590]);
 assert.equal(h.cards(),0);
 h.busy(false);h.step();
 assert.equal((await h.scanCore()).action,'alert');
 h.setNow(Date.parse('2026-12-29T22:05:00Z'));
 assert.equal((await h.scanCore({force:true})).action,'closed');
 assert.equal(h.records.length,1);
});
