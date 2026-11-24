const fs=require('fs');
const F=fs.readFileSync('lib/fixgeo.txt','utf8').trim();
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before103');
const s=a.indexOf('function fixGeometry');
if(s<0){ console.log('MISS fn'); process.exit(1); }
const pO=a.indexOf('(',s), pC=a.indexOf(')',pO);
const bO=a.indexOf('{',pC);
let d=0,i=bO;
for(;i<a.length;i++){ if(a[i]==='{')d++; else if(a[i]==='}'){d--; if(d===0)break;} }
a=a.slice(0,s)+F+a.slice(i+1);
if(a.indexOf('}, price), atr)')>-1){ a=a.split('}, price), atr)').join('}, price), price, atr)'); console.log('OK call'); }
else console.log('MISS call');
fs.writeFileSync(P,a,'utf8');
console.log('OK fn');