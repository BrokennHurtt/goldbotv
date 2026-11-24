const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
if(a.indexOf('DBGX')>-1){ console.log('ALREADY'); process.exit(0); }
const i=a.indexOf('verdict: verdict,');
const r=a.lastIndexOf('return {',i);
if(i<0||r<0){ console.log('MISS'); process.exit(1); }
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
const L="  try { console.log('DBGX', el, eh, mid, sl, tp1, tp2, dec, verdict, atr); } catch(e) {}";
a=a.slice(0,r)+L+NL+a.slice(r);
fs.writeFileSync(P,a,'utf8');
console.log('OK log added');