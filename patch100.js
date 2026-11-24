const fs=require('fs');
const P='public/index.html';
let h=fs.readFileSync(P,'utf8');
const i=h.indexOf('var _e=s.entry');
if(i<0){ console.log('MISS'); process.exit(1); }
const j=h.indexOf("'-';", i);
if(j<0){ console.log('MISS end'); process.exit(1); }
const NEW="var _m2=(Number(lo)+Number(hi))/2;var _k2=Math.abs(_m2-Number(sl));var _w2=Math.abs(Number(tp1)-_m2);$('rr').textContent=(_k2>0&&_w2>0)?'1:'+(_w2/_k2).toFixed(2):'-';";
h=h.slice(0,i)+NEW+h.slice(j+4);
fs.writeFileSync(P,h,'utf8');
console.log('OK rr v2');