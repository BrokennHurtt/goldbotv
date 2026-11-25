const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak112', s);
let ok = 0, miss = 0;
function rep(label, from, to) {
  if (s.indexOf(from) < 0) { console.log('MISS ' + label); miss++; return; }
  s = s.replace(from, to); console.log('APPLIED ' + label); ok++;
}
const b0 = s;
s = s.replace(/\r?\n[ \t]*\}[ \t]*\r?\n([ \t]*)try \{ console\.log\('DBGX'/, "\n$1try { console.log('DBGX'");
if (s !== b0) { console.log('APPLIED stray brace'); ok++; } else { console.log('MISS stray brace'); miss++; }
rep('rationale fill',
  "rationale: String(sig.rationale || '').slice(0, 600),",
  "'FILL ' + r(el, dec) + '-' + r(eh, dec) + ' only, no fill = no trade. ' + String(sig.rationale || '').slice(0, 600),");
rep('invalidation',
  "invalidation: String(sig.invalidation || '').slice(0, 250),",
  "(verdict === 'SELL' ? 'M15 close above ' : 'M15 close below ') + r(verdict === 'SELL' ? sl - Math.abs(sl - mid) * 0.25 : sl + Math.abs(sl - mid) * 0.25, dec) + ' kills the idea.',");
fs.writeFileSync(p, s);
console.log('ok=' + ok + ' miss=' + miss);