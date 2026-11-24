const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before85');
const O="getCandlesCached(symbol, 'H4', 120, 900000)";
const N="getCandlesCached(symbol, 'H4', 120, 900000).catch(function(){ return []; })";
if(a.indexOf('.catch(function(){ return []; })')>-1){ console.log('ALREADY'); }
else if(a.indexOf(O)>-1){ a=a.split(O).join(N); console.log('OK guarded'); }
else { console.log('MISS'); }
fs.writeFileSync(P,a,'utf8');