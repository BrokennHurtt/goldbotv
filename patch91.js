const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before91');
if(a.indexOf('rrMin')>-1){ console.log('ALREADY'); }
else {
  const i=a.indexOf('verdict: verdict,');
  const r=a.lastIndexOf('return {', i);
  if(i<0||r<0){ console.log('MISS'); }
  else {
    const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
    const INS=[
      "  if (verdict !== 'WAIT') {",
      "    if (Math.abs(tp1 - mid) < Math.abs(mid - sl) * 1.2) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.5 : mid + Math.abs(mid - sl) * 1.5;",
      "    if (Math.abs(tp2 - mid) < Math.abs(tp1 - mid) * 1.6) tp2 = verdict === 'SELL' ? tp1 - Math.abs(tp1 - mid) * 0.6 : tp1 + Math.abs(tp1 - mid) * 0.6;",
      "  }",
      ""
    ].join(NL);
    a=a.slice(0,r)+INS+a.slice(r);
    fs.writeFileSync(P,a,'utf8');
    console.log('OK tp guard');
  }
}