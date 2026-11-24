const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
if(a.indexOf('const _rk')>-1){ console.log('ALREADY'); process.exit(0); }
const i=a.indexOf('verdict: verdict,');
const r=a.lastIndexOf('return {',i);
if(i<0||r<0){ console.log('MISS'); process.exit(1); }
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
const L1='  const _rk = Math.abs(mid - sl);';
const L2="  if (!tp1 || !isFinite(tp1) || tp1 <= 0) tp1 = verdict === 'SELL' ? mid - _rk : mid + _rk;";
const L3="  if (!tp2 || !isFinite(tp2) || tp2 <= 0) tp2 = verdict === 'SELL' ? mid - _rk * 2 : mid + _rk * 2;";
a=a.slice(0,r)+L1+NL+L2+NL+L3+NL+a.slice(r);
fs.writeFileSync(P,a,'utf8');
console.log('OK tp fallback');