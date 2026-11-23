const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
if(a.indexOf('!el || !eh')>-1){ console.log('already'); process.exit(0); }
fs.copyFileSync(P,'lib/analyze.js.before74');
const i=a.indexOf('verdict: verdict,');
if(i<0){ console.log('MISS verdict'); process.exit(1); }
const r=a.lastIndexOf('return {', i);
if(r<0){ console.log('MISS return'); process.exit(1); }
const NL = a.indexOf('\r\n')>-1 ? '\r\n' : '\n';
const INS=[
"  if (verdict === 'WAIT' && (stance === 'bullish' || stance === 'bearish')) {",
"    verdict = stance === 'bullish' ? 'BUY' : 'SELL';",
"    if (!el || !eh) { el = px - atr * 0.15; eh = px + atr * 0.15; }",
"    if (verdict === 'SELL') {",
"      if (!sl || sl - eh < minD) sl = eh + minD;",
"      if (!tp1 || tp1 - el < minD * 1.4) tp1 = el - minD * 1.4;",
"      if (!tp2 || tp2 > tp1 - minD * 1.8) tp2 = tp1 - minD * 1.8;",
"    } else {",
"      if (!sl || el - sl < minD) sl = el - minD;",
"      if (!tp1 || tp1 - eh < minD * 1.4) tp1 = eh + minD * 1.4;",
"      if (!tp2 || tp2 < tp1 + minD * 1.8) tp2 = tp1 + minD * 1.8;",
"    }",
"  }",
""
].join(NL);
a=a.slice(0,r)+INS+a.slice(r);
fs.writeFileSync(P,a,'utf8');
console.log('OK inserted');