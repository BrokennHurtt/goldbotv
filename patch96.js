const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before96');
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
const OLD='{ price: atr, atr: dec }';
const NEW='{ price: price, atr: atr, dec: dec, h4: (h4 && h4.length) ? metrics(h4) : null }';
if(a.indexOf(OLD)>-1){ a=a.split(OLD).join(NEW); console.log('OK ctx fixed'); } else console.log('MISS ctx');
const i=a.indexOf('verdict: verdict,');
const r=a.lastIndexOf('return {', i);
if(i>-1&&r>-1){
  const INS=[
    '  if (ctx.h4) {',
    "    if (verdict === 'BUY' && ctx.h4.ema20 < ctx.h4.ema50 && conf < 62) verdict = 'WAIT';",
    "    if (verdict === 'SELL' && ctx.h4.ema20 > ctx.h4.ema50 && conf < 62) verdict = 'WAIT';",
    '  }',
    ''
  ].join(NL);
  a=a.slice(0,r)+INS+a.slice(r);
  console.log('OK direction check');
} else console.log('MISS return');
fs.writeFileSync(P,a,'utf8');
console.log('done');