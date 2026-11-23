const fs=require('fs');
function plainBox(o){
 try{
  if(!o) return '';
  var sig=o.signal||o;
  var s=String(sig.signal||sig.dir||sig.action||(typeof sig==='string'?sig:'')).toUpperCase();
  if(s.indexOf('BUY')>-1) s='BUY'; else if(s.indexOf('SELL')>-1) s='SELL'; else if(s.indexOf('WAIT')>-1) s='WAIT'; else return '';
  var r=String(sig.reason||sig.why||sig.note||o.reason||'').trim();
  r=r.replace(/[\r\n\t]+/g,' ').replace(/\s{2,}/g,' ').replace(/[`*_#>]/g,'').trim();
  if(r.length>300) r=r.slice(0,297).replace(/[ ,;]$/,'')+'...';
  var e=Number(sig.entry||0)||0;
  var head='';
  if(s==='BUY') head='Plan: buy limit near '+(e?e.toFixed(2):'the pullback level')+'. ';
  if(s==='SELL') head='Plan: sell limit near '+(e?e.toFixed(2):'the rally level')+'. ';
  if(!r){ if(s==='WAIT') r='Chart is unclear right now. Wait for a cleaner setup, then analyze again.'; else r='Setup found. Wait for price to reach the entry level before taking it.'; }
  var cls=s==='BUY'?'p-buy':(s==='SELL'?'p-sell':'p-wait');
  return '<div class="plain '+cls+'">'+head+r+'</div>';
 }catch(_){ return ''; }
}
const HP='public/index.html';
let h=fs.readFileSync(HP,'utf8');
fs.copyFileSync(HP,HP+'.bak66');
let start=h.indexOf('function plainBox'); if(start<0) start=h.indexOf('plainBox = function');
if(start<0){ console.log('MISS plainBox'); process.exit(1); }
const pOpen=h.indexOf('(',start), pClose=h.indexOf(')',pOpen), bOpen=h.indexOf('{',pClose);
let depth=0,i=bOpen; for(;i<h.length;i++){ if(h[i]==='{')depth++; else if(h[i]==='}'){depth--; if(depth===0)break;} } const end=i+1;
h=h.slice(0,start)+plainBox.toString()+h.slice(end);
const CSS='.plain{margin:12px 0;padding:12px 14px;border-radius:10px;background:#141a22;border:1px solid #24303d;color:#c8d3de;font-size:14px;line-height:1.6}.plain.p-buy{border-left:3px solid #1f9d63}.plain.p-sell{border-left:3px solid #c9453f}.plain.p-wait{border-left:3px solid #b98a2a}';
if(/\.plain\s*\{/.test(h)) h=h.replace(/\.plain\s*\{[^}]*\}/g,CSS); else if(h.indexOf('</style>')>-1) h=h.replace('</style>',CSS+'\n</style>');
fs.writeFileSync(HP,h,'utf8');
console.log('HTML-OK');