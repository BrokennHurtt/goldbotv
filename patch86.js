const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before86');
if(a.indexOf('const userText =')>-1){
  a=a.replace('const userText =','let userText =');
  console.log('OK const -> let');
} else if(a.indexOf('let userText =')>-1){ console.log('ALREADY'); }
else { console.log('MISS'); }
fs.writeFileSync(P,a,'utf8');