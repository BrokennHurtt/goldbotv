const fs=require('fs');
const P='lib/scanner.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/scanner.js.before75');
function sub(o,n){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+o.slice(0,34)); } else { console.log('MISS '+o.slice(0,34)); } }
sub('if (!state.enabled || busy) return;','if (!state.enabled) return;\n  if (busy) { timer = setTimeout(tick, 3000); return; }');
sub('finally { busy = false; save(); }','finally { busy = false; save(); if (state.enabled) timer = setTimeout(tick, 15000); }');
sub('if (timer) timer = setInterval(tick, 60000);','if (!timer) timer = setTimeout(tick, 0);');
sub('if (timer) { clearInterval(timer); timer = null; }','if (timer) { clearTimeout(timer); timer = null; }');
fs.writeFileSync(P,a,'utf8');
console.log('done');