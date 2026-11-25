const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak113', s);
let ok = 0, miss = 0;
const b0 = s;
s = s.replace(/(\r?\n[ \t]*)('FILL ' \+ r\(el, dec\))/, "$1rationale: $2");
if (s !== b0) { console.log('APPLIED rationale key'); ok++; } else { console.log('MISS rationale key'); miss++; }
const b1 = s;
s = s.replace(/(\r?\n[ \t]*)(\(verdict === 'SELL' \? 'M15 close above ')/, "$1invalidation: $2");
if (s !== b1) { console.log('APPLIED invalidation key'); ok++; } else { console.log('MISS invalidation key'); miss++; }
fs.writeFileSync(p, s);
console.log('ok=' + ok + ' miss=' + miss);