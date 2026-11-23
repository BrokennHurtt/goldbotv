const fs=require('fs');
const P='lib/scanner.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/scanner.js.before77');
const OLD='if (state.enabled && !timer) { timer = setInterval(tick, 60000); }';
const NEW='if (state.enabled && !timer) { timer = setTimeout(tick, 0); }';
if(a.indexOf(OLD)>-1){ a=a.split(OLD).join(NEW); console.log('APPLIED 330'); }
else if(a.indexOf('setInterval(tick')<0){ console.log('ALREADY'); }
else { console.log('MISS 330'); }
fs.writeFileSync(P,a,'utf8');
console.log('setInterval left: '+(a.match(/setInterval\(tick/g)||[]).length);