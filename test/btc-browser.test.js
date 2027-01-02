'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const test=require('node:test');
const {createDashboard}=require('../lib/dashboard-ui');
const options={skip:!process.env.GOLDBOT_PLAYWRIGHT||!process.env.GOLDBOT_BROWSER,timeout:45000};
const baseline='/goldbot-fvg-admission-release-2d7036fd-5a45-4b81-9209-d0e2b9c94981/public';
const now=()=>Date.now();
const bars=(tf,price)=>{
 const sec={M5:300,M15:900,H1:3600,H4:14400}[tf];
 const t=Math.floor(now()/1000/sec)*sec;
 return Array.from({length:150},(_,i)=>({t:t-(149-i)*sec,o:price+(i%7),h:price+10+(i%7),l:price-10+(i%7),c:price+5+(i%7),v:2}));
};
function quote(symbol,price){
 return {symbol,source:symbol==='XAUUSD'?'exness_ws':'fixture',at:now()-500,sourceAt:now()-500,
   price,bid:price,ask:price+.21,marketState:'open'};
}
async function start(directory){
 let mode='ok', aiCalls=0, btcQuotes=0, goldQuotes=0;
 const dashboard=createDashboard({directory,listSince:async()=>[],
   getPairedQuote:async()=>{goldQuotes++;return quote('XAUUSD',3530);},
   getCandles:async(_s,tf)=>bars(tf,3525),
   btcMarket:{quote:async()=>{btcQuotes++;return quote('BTCUSDT',98500.05);},candles:async tf=>bars(tf,98520)}});
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(await dashboard(req,res,url))return;
  const json=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};
  if(url.pathname==='/api/analysis-session')return json({active:true});
  if(url.pathname==='/api/analyze'&&req.method==='POST'){
   aiCalls++;
   const parts=[];for await(const part of req)parts.push(part);
   const {symbol}=JSON.parse(Buffer.concat(parts));
   assert.equal(symbol,'BTCUSDT');
   if(mode==='error'){
    await new Promise(r=>setTimeout(r,500));
    mode='ok';
    return json({error:'BTC feed unavailable',requestId:req.headers['x-analysis-request-id']},503);
   }
   if(mode==='BUY'||mode==='SELL'){
    const buy=mode==='BUY';
    const trade_plan={side:mode,order_type:'LIMIT',entry_low:buy?98000:99000,
     entry_high:buy?98100:99100,stop_loss:buy?97000:100000,tp1:buy?99500:97500,valid_minutes:60};
    mode='ok';
    return json({symbol:'BTCUSDT',at:now(),requestId:req.headers['x-analysis-request-id'],signal:{symbol:'BTCUSDT',verdict:'WAIT',
     rationale:'BTC pending fixture',market_regime:'range',trade_plan}});
   }
   return json({symbol:'BTCUSDT',at:now(),requestId:req.headers['x-analysis-request-id'],signal:{
    verdict:'BUY',rationale:'BTC only fixture',market_regime:'BUY',
    trade_plan:{side:'BUY',order_type:'MARKET_REFERENCE',entry_low:98490,entry_high:98510,
      stop_loss:97000,tp1:99500,valid_minutes:120}}});
  }
  return json({},404);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {origin:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(r=>server.close(r)),
  error:()=>{mode='error';}, limit:side=>{mode=side;}, counters:()=>({aiCalls,btcQuotes,goldQuotes})};
}
async function shot(p,name){
 if(process.env.GOLDBOT_BTC_SCREENSHOTS)
  await p.screenshot({path:path.join(process.env.GOLDBOT_BTC_SCREENSHOTS,name+'.png'),fullPage:true,animations:'disabled'});
}

test('BTC symbol switching, socket reconnect and manual analysis on desktop and mobile',options,async()=>{
 const {chromium}=require(process.env.GOLDBOT_PLAYWRIGHT);
 const browser=await chromium.launch({executablePath:process.env.GOLDBOT_BROWSER,headless:true});
 const app=await start(path.resolve(__dirname,'../public'));
 const previous=process.env.GOLDBOT_BTC_SCREENSHOTS && fs.existsSync(osPath())?await start(osPath()):null;
 function osPath(){return 'C:/Users/AOC/AppData/Local/Temp'+baseline;}
 try {
  for(const mobile of [false,true]){
   const kind=mobile?'mobile':'desktop';
   const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:900},isMobile:mobile,hasTouch:mobile});
   const errors=[];
   page.on('pageerror',error=>errors.push(error.message));
   await page.addInitScript(()=>{
    class FixtureSocket extends EventTarget {
     constructor(url){super();this.url=url;window.testSockets.push(this);}
     close(){if(this.closed)return;this.closed=true;this.dispatchEvent(new Event('close'));}
     sendTicker(symbol='BTCUSDT'){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({
       e:'24hrTicker',s:symbol,E:Date.now()-100,b:'98502.03',a:'98502.04'})}));}
    }
    window.testSockets=[];
    window.WebSocket=FixtureSocket;
   });
   if(previous){
    await page.goto(previous.origin+'/dashboard');
    await page.locator('#chart-message').waitFor({state:'hidden'});
    await shot(page,'before-gold-'+kind);
   }
   await page.goto(app.origin+'/dashboard');
   await page.locator('#chart-message').waitFor({state:'hidden'});
   assert.equal(await page.locator('#chart-title').innerText(),'XAUUSD');
   assert.equal(await page.evaluate(()=>testSockets.length),0);
   await shot(page,'after-gold-'+kind);
   await page.locator('#market-symbol').selectOption('BTCUSDT');
   await page.waitForURL(url=>url.searchParams.get('symbol')==='BTCUSDT');
   await page.locator('#chart-message').waitFor({state:'hidden'});
   assert.equal(await page.locator('#chart-title').innerText(),'BTCUSDT');
   assert.equal(await page.locator('#candle-o').innerText(),'98,522.00');
   await page.waitForFunction(()=>testSockets.length===1);
   await page.evaluate(()=>testSockets[0].sendTicker('XAUUSD'));
   assert.notEqual(await page.locator('#quote').innerText(),'98,502.03');
   await page.evaluate(()=>testSockets[0].sendTicker());
   await page.waitForFunction(()=>document.querySelector('#quote').textContent==='98,502.03');
   await shot(page,'after-btc-'+kind);
   await page.evaluate(()=>testSockets[0].close());
   await page.waitForFunction(()=>testSockets.length===2,null,{timeout:5500});
   assert.equal(await page.evaluate(()=>testSockets.filter(x=>!x.closed).length),1);
   assert.equal(await page.locator('#free-analysis').isHidden(),true);
   let before=app.counters().aiCalls;
   await page.locator('#market-run').click();
   await page.locator('#market-result').getByText('BTC only fixture',{exact:false}).waitFor();
   assert.equal(app.counters().aiCalls,before+1);
   await shot(page,'after-btc-ai-'+kind);
   for(const side of ['BUY','SELL']){
    app.limit(side);
    before=app.counters().aiCalls;
    await page.locator('#market-run').click();
    const result=page.locator('#market-result');
    await result.getByText(side+' LIMIT',{exact:true}).waitFor();
    assert.equal(await result.locator('.entry dd').innerText(),side==='BUY'?'98,000.00 – 98,100.00':'99,000.00 – 99,100.00');
    assert.equal(await result.locator('.stop dd').innerText(),side==='BUY'?'97,000.00':'100,000.00');
    assert.equal(await result.locator('.target dd').innerText(),side==='BUY'?'99,500.00':'97,500.00');
    assert.equal(await result.getByText('1:'+(side==='BUY'?'1.38':'1.63'),{exact:true}).count(),1);
    assert.match(await result.locator('dd').last().innerText(),/ UTC$/);
    assert.equal(app.counters().aiCalls,before+1);
   }
   app.error();
   before=app.counters().aiCalls;
   await page.locator('#market-run').click();
   assert.equal(await page.locator('#market-run').isDisabled(),true);
   await page.getByText('BTC feed unavailable',{exact:true}).waitFor();
   assert.equal(app.counters().aiCalls,before+1);
   assert.equal(await page.locator('#market-run').isEnabled(),true);
   await shot(page,'after-btc-error-'+kind);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.deepEqual(errors,[]);
   app.error();
   before=app.counters().aiCalls;
   await page.locator('#market-run').click();
   const submitted=Date.now();
   while(app.counters().aiCalls===before && Date.now()-submitted<3000)
    await new Promise(resolve=>setTimeout(resolve,20));
   assert.equal(app.counters().aiCalls,before+1);
   await page.locator('#market-symbol').selectOption('XAUUSD');
   await page.waitForURL(url=>!url.searchParams.has('symbol'));
   assert.equal(await page.locator('#chart-title').innerText(),'XAUUSD');
   assert.equal(await page.getByText('BTC only fixture',{exact:false}).count(),0);
   assert.equal(await page.getByText('BTC feed unavailable',{exact:true}).count(),0);
   await page.close();
  }
 } finally {await browser.close();await app.close();await previous?.close();}
});
