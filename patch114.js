const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak114', s);
let ok = 0, miss = 0;
function rep(l, f, t) {
  if (s.indexOf(f) < 0) { console.log('MISS ' + l); miss++; return; }
  s = s.replace(f, t); console.log('APPLIED ' + l); ok++;
}
rep('rationale rule',
  "- rationale: 45 words maximum, and must contain the confirmation trigger that validates the entry.",
  "- rationale: 45 words maximum, and must contain the confirmation trigger that validates the entry. Do NOT write price numbers in rationale; the app inserts the entry levels.");
rep('invalidation rule',
  "- invalidation: 15 words maximum, naming one price and the candle behaviour that kills the setup.",
  "- invalidation: 15 words maximum, naming the candle behaviour that kills the setup (no price needed; the app inserts it).");
fs.writeFileSync(p, s);
console.log('ok=' + ok + ' miss=' + miss);