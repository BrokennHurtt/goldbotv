const fs=require('fs');
function plainBox(o){
 try{
  if(!o) return '';
  var S=(o.signal&&typeof o.signal==='object')?o.signal:o;
  var v=String(S.verdict||S.signal||o.signal||o.verdict||'').toUpperCase();
  if(!v) return '';
  var macro=S.macro||o.macro||{};
  var st=String(macro.stance||'').toLowerCase();
  var conf=Number(S.confidence||o.confidence||0)||0;
  var e=S.entry||o.entry||{};
  var lo=Number(e.low||0)||0, hi=Number(e.high||0)||0;
  var sl=Number(S.stop_loss||o.stop_loss||0)||0;
  var t1=Number(S.tp1||o.tp1||0)||0;
  var t2=Number(S.tp2||o.tp2||0)||0;
  var f=function(n){ return n?n.toFixed(2):'-'; };
  var why='', plan='';
  if(v.indexOf('BUY')>-1){
    why='Direction is UP'+(st?' (H1 trend is '+st+')':'')+'.'+(conf?' Confidence '+conf+'%.':'');
    plan='Wait for price to come down into '+f(lo)+' - '+f(hi)+', then BUY. Stop loss '+f(sl)+' if it goes wrong. First target '+f(t1)+', second target '+f(t2)+'.';
  } else if(v.indexOf('SELL')>-1){
    why='Direction is DOWN'+(st?' (H1 trend is '+st+')':'')+'.'+(conf?' Confidence '+conf+'%.':'');
    plan='Wait for price to come up into '+f(lo)+' - '+f(hi)+', then SELL. Stop loss '+f(sl)+' if it goes wrong. First target '+f(t1)+', second target '+f(t2)+'.';
  } else {
    why='No clear direction right now.';
    plan='Wait for a cleaner setup, then analyze again.';
  }
  var r=String(S.rationale||o.rationale||S.reason||o.reason||'').trim();
  r=r.replace(/[\r\n\t]+/g,' ').replace(/\s{2,}/g,' ').trim();
  if(r.length>220) r=r.slice(0,217)+'...';
  var cls=v.indexOf('BUY')>-1?'p-buy':(v.indexOf('SELL')>-1?'p-sell':'p-wait');
  return '<div class="plain '+cls+'">'+
   '<div class="plain-h">WHY</div><div>'+why+'</div>'+
   '<div class="plain-h">WHAT TO DO</div><div>'+plan+'</div>'+
   (r?'<div class="plain-t">Technical: '+r+'</div>':'')+
   '</div>';
 }catch(_){ return ''; }
}
const HP='public/index.html';
let h=fs.readFileSync(HP,'utf8');
fs.copyFileSync(HP,'public/index.html.before88');
let start=h.indexOf('function plainBox');
if(start<0) start=h.indexOf('plainBox = function');
if(start<0){ console.log('MISS'); process.exit(1); }
const pOpen=h.indexOf('(',start), pClose=h.indexOf(')',pOpen);
const bOpen=h.indexOf('{',pClose);
let depth=0,i=bOpen;
for(;i<h.length;i++){ if(h[i]==='{')depth++; else if(h[i]==='}'){depth--; if(depth===0)break;} }
h=h.slice(0,start)+plainBox.toString()+h.slice(i+1);
fs.writeFileSync(HP,h,'utf8');
console.log('OK fixed box');