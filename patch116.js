const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak116', s);
const from = 'stance: stance,';
const to = "stance: String((typeof macro !== 'undefined' && macro && macro.stance) || '').toLowerCase() || 'neutral',";
if (s.indexOf(from) < 0) { console.log('MISS stance'); process.exit(1); }
s = s.replace(from, to);
fs.writeFileSync(p, s);
console.log('APPLIED stance');
const L = s.split('\n').map(function (x) { return x.replace(/\r$/, ''); });
for (let k = 0; k < L.length; k++) { if (L[k].indexOf('macro: { stance:') >= 0) console.log('LINE ' + (k + 1) + ': ' + L[k]); }