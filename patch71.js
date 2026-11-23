const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before71');
const R=[
['mid-range with no named level: WAIT.','mid-range with no named level: still pick the H4/H1 bias direction and use the nearest level, do not WAIT.'],
['If H1 is neutral: WAIT, unless the M15 setup is a clean scalp back to a named H1 level.','If H1 is neutral: follow the M15 structure and pick BUY or SELL; WAIT only if M15 is total chop.'],
['If they conflict: WAIT, unless the M15 setup is a counter-trend scalp back to the named H1 level, then say so in rationale.','If they conflict: follow the H1 bias and tighten the limit, then say so in rationale.'],
['If the swing sits closer than 0.5 x ATR14, return WAIT.','If the swing sits closer than 0.5 x ATR14, widen the stop instead of returning WAIT.'],
['Closer than 0.5: return WAIT.','Closer than 0.5: widen the stop.'],
['If a 1.5 R target is impossible with the structure stop, return WAIT.','If a 1.5 R target is impossible with the structure stop, tighten the stop or use the next level; do not return WAIT.'],
['WAIT uses 0-49.','WAIT is a last resort and uses 0-39.'],
['Width must not exceed 0.35 x ATR14.','Width should be 0.35 to 0.6 x ATR14.'],
['The zone must sit within 0.6 x ATR14 of the live price.','The zone must sit within 1.0 x ATR14 of the live price.'],
['If H1 and M15 align and price is at a named level: BUY or SELL.','If H1 and M15 align and price is at a named level: BUY or SELL. This is the normal case and must produce a trade.'],
['- Only use confidence below 40 when you are close to calling WAIT.','- If macro stance is bullish or bearish you may NOT return WAIT unless the last 3 M15 candles all sit inside one small range.\n- Aim to produce BUY or SELL on at least 3 out of 4 analyses.']
];
let ok=0,skip=0,miss=0;
for(const [o,n] of R){
 if(a.indexOf(o)>-1){ a=a.split(o).join(n); ok++; }
 else if(a.indexOf(n.split('\n')[0].slice(0,25))>-1){ skip++; }
 else { miss++; console.log('MISS '+o.slice(0,40)); }
}
fs.writeFileSync(P,a,'utf8');
console.log('ok='+ok+' skip='+skip+' miss='+miss+' leftWAIT='+((a.match(/return WAIT/g)||[]).length));