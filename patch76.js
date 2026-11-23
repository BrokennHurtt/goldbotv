const fs=require('fs');
const P='lib/scanner.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/scanner.js.before76');
function sub(o,n){
  if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('APPLIED '+o.slice(0,30)); }
  else if(a.indexOf(n.split('\n')[0])>-1){ console.log('ALREADY '+o.slice(0,30)); }
  else { console.log('MISS    '+o.slice(0,30)); }
}
sub('if (!state.enabled || busy) return;','if (!state.enabled) return;\n  if (busy) { timer = setTimeout(tick, 3000); return; }');
sub('finally { busy = false; save(); }','finally { busy = false; save(); if (state.enabled) timer = setTimeout(tick, 15000); }');
sub('if (timer) timer = setInterval(tick, 60000);','if (!timer) timer = setTimeout(tick, 0);');
sub('if (timer) { clearInterval(timer); timer = null; }','if (timer) { clearTimeout(timer); timer = null; }');
fs.writeFileSync(P,a,'utf8');
console.log('--- state ---');
a.split('\n').forEach((ln,i)=>{ if(/busy|setInterval|setTimeout|clearInterval|clearTimeout/.test(ln)) console.log((i+1)+': '+ln.trim()); });