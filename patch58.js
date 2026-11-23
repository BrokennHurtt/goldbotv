const fs = require('fs');
let p = fs.readFileSync('public/scalp.html', 'utf8');
const A = "var _m=String(e.message||'');if(/http 5|502|503|504|500|unexpected token|failed to fetch|aborted|busy|network/i.test(_m))_m='AI busy, please retry';toast(_m);";
if (p.indexOf('DEBUGRAW') > -1) { console.log('already'); process.exit(0); }
if (p.indexOf(A) < 0) { console.log('MISS'); process.exit(1); }
p = p.replace(A, "toast('DBG ' + String(e.message||''));");
fs.writeFileSync('public/scalp.html', p);
console.log('OK');
