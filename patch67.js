const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
if(a.indexOf('last resort')>-1){ console.log('already patched'); process.exit(0); }
fs.copyFileSync(P,P+'.bak67');
const R=[
 [/mid-range with no named level: WAIT\./g,'mid-range with no named level: still pick the H4/H1 bias direction and use the nearest level, do not WAIT.'],
 [/If H1 is neutral: WAIT, unless the M15 setup is a clean scalp back to a named H1 level\./g,'If H1 is neutral: follow the M15 structure and pick BUY or SELL; WAIT only if M15 is total chop.'],
 [/H1 neutral: WAIT\. Never take a trade when H1 stance is neutral\./g,'H1 neutral: follow the M15 structure and pick BUY or SELL. Never skip a trade just because H1 is neutral.'],
 [/If they conflict: WAIT, unless the M15 setup is a counter-trend scalp back to a named H1 level; then state that in rationale\./g,'If they conflict: follow the H1 bias and tighten the limit; state the conflict in rationale.'],
 [/H1 and M15 conflict: WAIT, unless the M15 setup is a counter-trend scalp back to a named H1 level; then state that in rationale\./g,'H1 and M15 conflict: follow the H1 bias and tighten the limit; state the conflict in rationale.'],
 [/If the swing sits closer than 0\.5 x ATR14, return WAIT\./g,'If the swing sits closer than 0.5 x ATR14, widen the stop instead of returning WAIT.'],
 [/Closer than 0\.5: return WAIT\. Further than 1\.5: keep the swing stop and note reduced size\./g,'Closer than 0.5: widen the stop. Further than 1.5: keep the swing stop and note reduced size.'],
 [/If a 1\.5 R target is impossible with the structure stop, return WAIT\./g,'If a 1.5 R target is impossible with the structure stop, tighten the stop or use the next level; do not return WAIT.'],
 [/WAIT uses 0-49 confidence\./g,'WAIT is a last resort and uses 0-39 confidence.'],
 [/WAIT uses 0-49\. Never output above 95\./g,'WAIT is a last resort and uses 0-39. Never output above 95.']
];
let ok=0,miss=0;
for(const [re,to] of R){ if(re.test(a)){ a=a.replace(re,to); ok++; } else { miss++; console.log('MISS '+re); } }
fs.writeFileSync(P,a,'utf8');
console.log('replaced='+ok+' miss='+miss);