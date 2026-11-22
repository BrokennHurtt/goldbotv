const fs = require('fs');
let s = fs.readFileSync('lib/analyze.js', 'utf8');
if (s.indexOf('WAIT-GUARD') > -1) { console.log('already'); process.exit(0); }
const A = 'sig.risk_reward = (Math.abs(Number(sig.tp1) - Number(sig.entry)) / risk2).toFixed(2);';
const i = s.indexOf(A);
if (i < 0) { console.log('MISS anchor'); process.exit(1); }
const lineStart = s.lastIndexOf('\n', i) + 1;
const guard = [
  '  /* WAIT-GUARD */',
  '  if (String(sig.verdict || "").toUpperCase() === "WAIT") {',
  '    sig.entry_low = 0; sig.entry_high = 0; sig.entry = 0;',
  '    sig.sl = 0; sig.stop_loss = 0;',
  '    sig.tp1 = 0; sig.tp2 = 0; sig.tp3 = 0;',
  '    sig.rr_tp1 = 0; sig.rr_tp2 = 0;',
  '    sig.risk_reward = "0";',
  '    sig.engines_agree = false;',
  '    return sig;',
  '  }',
  ''
].join(String.fromCharCode(10));
s = s.slice(0, lineStart) + guard + s.slice(lineStart);
fs.writeFileSync('lib/analyze.js', s);
console.log('OK wait guard added');
