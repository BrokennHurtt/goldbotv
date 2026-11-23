const fs = require('fs');
let s = fs.readFileSync('public/index.html', 'utf8');
if (s.indexOf('AI busy') > -1) { console.log('already'); process.exit(0); }
const D = String.fromCharCode(36);
const A = D + 'err.textContent=e.message;';
const P = "var _m=String(e.message||'');if(/http 5|502|503|504|500|unexpected token|failed to fetch|aborted|busy|network/i.test(_m))_m='AI busy, please retry';";
const B = P + D + 'err.textContent=_m;';
if (s.indexOf(A) < 0) { console.log('MISS'); process.exit(1); }
s = s.replace(A, B);
fs.writeFileSync('public/index.html', s);
console.log('OK');
