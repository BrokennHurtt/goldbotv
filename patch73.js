const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
if(a.indexOf('stance === \x27bullish\x27 || stance === \x27bearish\x27) {\n    verdict')>-1){ console.log('already'); process.exit(0); }
fs.copyFileSync(P,'lib/analyze.js.before73');
const ANCH='  return {\n    verdict: verdict,';
if(a.indexOf(ANCH)<0){ console.log('MISS anchor'); process.exit(1); }
const INS=[
'  if (verdict === \x27WAIT\x27 && (stance === \x27bullish\x27 || stance === \x27bearish\x27)) {',
'    verdict = stance === \x27bullish\x27 ? \x27BUY\x27 : \x27SELL\x27;',
'    if (!el || !eh) { el = px - atr * 0.15; eh = px + atr * 0.15; }',
'    if (verdict === \x27SELL\x27) {',
'      if (!sl || sl - eh < minD) sl = eh + minD;',
'      if (!tp1 || tp1 - el < minD * 1.4) tp1 = el - minD * 1.4;',
'      if (!tp2 || tp2 > tp1 - minD * 1.8) tp2 = tp1 - minD * 1.8;',
'    } else {',
'      if (!sl || el - sl < minD) sl = el - minD;',
'      if (!tp1 || tp1 - eh < minD * 1.4) tp1 = eh + minD * 1.4;',
'      if (!tp2 || tp2 < tp1 + minD * 1.8) tp2 = tp1 + minD * 1.8;',
'    }',
'  }',
''
].join('\n');
a=a.replace(ANCH, INS+ANCH);
fs.writeFileSync(P,a,'utf8');
console.log('OK inserted');