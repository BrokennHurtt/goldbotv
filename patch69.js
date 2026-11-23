const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,P+'.bak69');
function sub(oldS,newS){ if(a.indexOf(oldS)>-1){ a=a.split(oldS).join(newS); console.log('OK  '+oldS.slice(0,40)); } else { console.log('MISS '+oldS.slice(0,40)); } }
sub('Closer than 0.5: return WAIT.','Closer than 0.5: widen the stop.');
sub('- Only use confidence below 40 when you are close to calling WAIT.',
 '- If macro stance is bullish or bearish you may NOT return WAIT unless the last 3 M15 candles all sit inside one small range. In that case pick the stance direction and put the limit at the range edge.\n- Only use confidence below 40 when you are close to calling WAIT.');
fs.writeFileSync(P,a,'utf8');
console.log('done');