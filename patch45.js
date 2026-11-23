const fs = require('fs');
const NL = String.fromCharCode(10);
let s = fs.readFileSync('public/index.html', 'utf8');
let n = 0;
if (s.indexOf('&n=3') > -1) { s = s.replace("&tf=' + tf + '&n=3')", "&tf=' + tf + '&n=300')"); n++; }
const A = "    var d = norm(j); if (!d || !d.length) return;" + NL + "    try { series.update(d[d.length - 1]); } catch (e) {}";
const B = "    var d = norm(j); if (!d || !d.length) return;" + NL +
  "    var r = null;" + NL +
  "    try { r = series.timeScale().getVisibleLogicalRange(); } catch (e0) {}" + NL +
  "    try { candles = d; series.setData(d); if (r) series.timeScale().setVisibleLogicalRange(r); } catch (e1) {}";
if (s.indexOf(A) > -1) { s = s.replace(A, B); n++; }
fs.writeFileSync('public/index.html', s);
console.log('patched ' + n + '/2');
