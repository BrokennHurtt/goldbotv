const fs = require('fs');
const p = 'lib/analyze.js';
let s = fs.readFileSync(p, 'utf8');
fs.writeFileSync(p + '.bak111', s);
const start = "let tp2 = Number(sig.tp2);";
const end = "try { console.log('DBGX'";
const i = s.indexOf(start);
const j = s.indexOf(end, i + 1);
if (i < 0 || j < 0) { console.log('MISS i=' + i + ' j=' + j); process.exit(1); }
const repl = [
  "let tp2 = Number(sig.tp2);",
  "const _risk = Math.abs(mid - sl) || minD;",
  "const _atr = (typeof atr === 'number' && isFinite(atr) && atr > 0) ? atr : minD;",
  "if (!isFinite(tp2) || (verdict === 'SELL' ? tp2 >= tp1 : tp2 <= tp1)) tp2 = verdict === 'SELL' ? tp1 - _risk : tp1 + _risk;",
  "if (Math.abs(tp2 - tp1) < _atr) tp2 = verdict === 'SELL' ? tp1 - _atr : tp1 + _atr;",
  "if (verdict === 'SELL' && tp2 > mid - _risk * 2) tp2 = mid - _risk * 2;",
  "if (verdict === 'BUY' && tp2 < mid + _risk * 2) tp2 = mid + _risk * 2;",
  "}",
  ""
].join("\r\n");
s = s.slice(0, i) + repl + s.slice(j);
fs.writeFileSync(p, s);
console.log('APPLIED tp2 block');
