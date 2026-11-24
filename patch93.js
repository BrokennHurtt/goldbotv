const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before93');
function sub(o,n,tag){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+tag); } else { console.log('MISS '+tag); } }
sub("    if (Math.abs(tp1 - mid) < Math.abs(mid - sl) * 1.2) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.5 : mid + Math.abs(mid - sl) * 1.5;",
"    if (Math.abs(tp1 - mid) < Math.abs(mid - sl) * 1.2) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.5 : mid + Math.abs(mid - sl) * 1.5;\n    if (Math.abs(tp1 - mid) > Math.abs(mid - sl) * 2.0) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.5 : mid + Math.abs(mid - sl) * 1.5;",
'tp1 cap');
sub("    if (Math.abs(tp2 - mid) < Math.abs(tp1 - mid) * 1.6) tp2 = verdict === 'SELL' ? tp1 - Math.abs(tp1 - mid) * 0.6 : tp1 + Math.abs(tp1 - mid) * 0.6;",
"    if (Math.abs(tp2 - mid) < Math.abs(tp1 - mid) * 1.6) tp2 = verdict === 'SELL' ? tp1 - Math.abs(tp1 - mid) * 0.6 : tp1 + Math.abs(tp1 - mid) * 0.6;\n    if (Math.abs(tp2 - mid) > Math.abs(mid - sl) * 3.0) tp2 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 2.5 : mid + Math.abs(mid - sl) * 2.5;",
'tp2 cap');
fs.writeFileSync(P,a,'utf8');
console.log('done');