const fs=require('fs');
const fn=fs.readFileSync('public/reason.js','utf8').trim();
const HP='public/index.html';
let h=fs.readFileSync(HP,'utf8');
fs.copyFileSync(HP,'public/index.html.before92');
let s=h.indexOf('function plainBox');
if(s<0){ console.log('MISS'); process.exit(1); }
const pO=h.indexOf('(',s), pC=h.indexOf(')',pO);
const bO=h.indexOf('{',pC);
let d=0,i=bO;
for(;i<h.length;i++){ if(h[i]==='{')d++; else if(h[i]==='}'){d--; if(d===0)break;} }
h=h.slice(0,s)+fn+h.slice(i+1);
fs.writeFileSync(HP,h,'utf8');
console.log('OK inline replaced len='+fn.length);