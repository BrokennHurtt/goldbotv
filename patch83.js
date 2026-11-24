const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before83');
const NL = a.indexOf('\r\n')>-1 ? '\r\n' : '\n';
function sub(o,n,tag){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+tag); } else { console.log('MISS '+tag); } }
sub('const m15 = pair[0], h1 = pair[1];','const m15 = pair[0], h1 = pair[1], h4 = pair[2];','destructure h4');
const ANCH='const out = await callModel(userText, imageBase64, _sys);';
const INS="  userText = userText + '\\n\\n' + ((h4 && h4.length) ? block('H4 MACRO (higher timeframe filter)', h4, metrics(h4)) : '') + '\\n\\n' + swingLines(m15, h1);";
if(a.indexOf(ANCH)>-1 && a.indexOf('swingLines(m15, h1)')<0){ a=a.replace(ANCH, INS+NL+ANCH); console.log('OK  insert H4+levels'); }
else if(a.indexOf('swingLines(m15, h1)')>-1){ console.log('OK  already inserted'); }
else { console.log('MISS insert'); }
fs.writeFileSync(P,a,'utf8');
console.log('swingFn='+(a.indexOf('function swingLines')>-1));