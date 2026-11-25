const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak115', s);
const from = "macro: { stance: stance, text: String(sig.macro.text || '').slice(0, 400) },";
const to = "macro: { stance: String(sig.macro && sig.macro.stance || '').toLowerCase() || 'neutral', text: String(sig.macro && sig.macro.text || '').slice(0, 400) },";
if (s.indexOf(from) < 0) { console.log('MISS macro'); process.exit(1); }
s = s.replace(from, to);
fs.writeFileSync(p, s);
console.log('APPLIED macro');