const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,P+'.bak68');
const R=[
 [/If they conflict: WAIT[^\n]*rationale\./g,'If they conflict: follow the H1 bias and tighten the limit; say so in rationale.'],
 [/Closer than 0\.5[^\n]*?reduced size\./g,'Closer than 0.5: widen the stop. Further than 1.5: keep the swing stop and note reduced size.'],
 [/WAIT uses 0-49[^\n]*/g,'WAIT is a last resort and uses 0-39. Never output above 95.']
];
for(const [re,to] of R){ if(re.test(a)){ a=a.replace(re,to); console.log('OK  '+re); } else { console.log('MISS '+re); } }
fs.writeFileSync(P,a,'utf8');
console.log('done');