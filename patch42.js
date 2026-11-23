const fs = require('fs');
const NL = String.fromCharCode(10);
let s = fs.readFileSync('public/index.html', 'utf8');
if (s.indexOf('function refreshChart') > -1) { console.log('already'); process.exit(0); }
const A = 'setInterval(loadChart,15000);';
const i = s.indexOf(A);
if (i < 0) { console.log('MISS'); process.exit(1); }
const F = [
'function refreshChart(){',
"  fetch('/api/chart?symbol=' + SYM + '&tf=' + tf).then(function(r){ return r.json(); }).then(function(j){",
'    var d = norm(j); if (!d || !d.length) return;',
'    try { series.update(d[d.length - 1]); } catch (e) {}',
'  }).catch(function(){});',
'}',
''
].join(NL);
s = s.slice(0, i) + F + 'setInterval(refreshChart,15000);' + s.slice(i + A.length);
fs.writeFileSync('public/index.html', s);
console.log('OK refreshChart');
