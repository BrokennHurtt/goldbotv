const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before94');
function sub(o,n,tag){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+tag); } else { console.log('MISS '+tag); } }
sub('Math.abs(mid - sl) * 1.2) tp1','Math.abs(mid - sl) * 0.9) tp1','tp1 min');
sub('Math.abs(mid - sl) * 1.5 : mid + Math.abs(mid - sl) * 1.5','Math.abs(mid - sl) * 1.0 : mid + Math.abs(mid - sl) * 1.0','tp1 target');
sub('Math.abs(mid - sl) * 2.0) tp1','Math.abs(mid - sl) * 1.4) tp1','tp1 cap');
sub('Math.abs(mid - sl) * 2.5 : mid + Math.abs(mid - sl) * 2.5','Math.abs(mid - sl) * 2.0 : mid + Math.abs(mid - sl) * 2.0','tp2 target');
sub('tp1 = entry midpoint plus 1.5 x risk in the trade direction. This is the minimum.','tp1 = entry midpoint plus 1.0 x risk in the trade direction. This is the minimum.','prompt tp1');
sub('tp2 = entry midpoint plus 2.5 x risk, or the next H1 level if that is closer.','tp2 = entry midpoint plus 2.0 x risk, or the next H1 level if that is closer.','prompt tp2');
fs.writeFileSync(P,a,'utf8');
console.log('done');