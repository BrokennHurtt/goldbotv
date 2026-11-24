const fs=require('fs');
const AP='lib/analyze.js';
const HP='public/index.html';
let a=fs.readFileSync(AP,'utf8');
let h=fs.readFileSync(HP,'utf8');
fs.copyFileSync(AP,'lib/analyze.js.bak110');
fs.copyFileSync(HP,'public/index.html.bak110');
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
const ANCH='const m15 = pair[0], h1 = pair[1], h4 = pair[2];';
const OP=[
"  const _days = {};",
"  for (const c of h1) {",
"    const _ts = c.t > 1e12 ? c.t : c.t * 1000;",
"    const _dd = new Date(_ts).toISOString().slice(0, 10);",
"    if (!_days[_dd]) _days[_dd] = { h: Number(c.h), l: Number(c.l), o: Number(c.o) };",
"    else { if (Number(c.h) > _days[_dd].h) _days[_dd].h = Number(c.h); if (Number(c.l) < _days[_dd].l) _days[_dd].l = Number(c.l); }",
"  }",
"  const _todayKey = new Date().toISOString().slice(0, 10);",
"  const _keys = Object.keys(_days).sort();",
"  const _prevKey = _keys.filter(function (k) { return k < _todayKey; }).pop();",
"  const _op = _days[_todayKey] ? _days[_todayKey].o : null;",
"  const _mlp = _prevKey ? (_days[_prevKey].h + _days[_prevKey].l) / 2 : null;",
""
].join(NL);
if(a.indexOf('_todayKey')<0 && a.indexOf(ANCH)>-1){ a=a.replace(ANCH, ANCH+NL+OP); console.log('OK op calc'); }
else console.log('SKIP op calc');
if(a.indexOf('decimals: dec,')>-1 && a.indexOf('op: _op')<0){ a=a.replace('decimals: dec,','decimals: dec, op: _op, mlp: _mlp,'); console.log('OK result fields'); }
else console.log('SKIP result fields');
const U="  if (d.op) lv.push({p:Number(d.op),c:'#e6eef5',t:'OP'});"+NL+"  if (d.mlp) lv.push({p:Number(d.mlp),c:'#b98a2a',t:'MLP'});"+NL;
if(h.indexOf("t:'OP'")<0 && h.indexOf('drawLevels(lv);')>-1){ h=h.replace('drawLevels(lv);', U+'drawLevels(lv);'); console.log('OK ui lines'); }
else console.log('SKIP ui lines');
fs.writeFileSync(AP,a,'utf8');
fs.writeFileSync(HP,h,'utf8');
console.log('done');