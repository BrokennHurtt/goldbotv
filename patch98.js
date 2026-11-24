const fs=require('fs');
let a=fs.readFileSync('lib/analyze.js','utf8');
const NEW="engines_agree: !!(ctx.h4 && ((verdict === 'SELL' && ctx.h4.ema20 < ctx.h4.ema50) || (verdict === 'BUY' && ctx.h4.ema20 > ctx.h4.ema50)))";
if(a.indexOf('engines_agree: agree')>-1){ a=a.split('engines_agree: agree').join(NEW); console.log('OK agree'); } else console.log('MISS agree');
fs.writeFileSync('lib/analyze.js',a);