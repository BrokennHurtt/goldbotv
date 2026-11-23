const fs = require('fs');
const NL = String.fromCharCode(10);

let v = fs.readFileSync('server.js', 'utf8');
if (v.indexOf('_n =') < 0) {
  const A = "const candles = await require('./lib/market').getCandles(s, tf, 300);";
  if (v.indexOf(A) > -1) {
    v = v.replace(A, "const _n = Math.min(300, Math.max(2, parseInt(u.searchParams.get('n') || '300', 10) || 300));" + NL + "      const candles = await require('./lib/market').getCandles(s, tf, _n);");
    fs.writeFileSync('server.js', v);
    console.log('OK n param');
  } else console.log('MISS server');
} else console.log('server already');

let h = fs.readFileSync('public/index.html', 'utf8');
if (h.indexOf('function refreshChart') > -1 && h.indexOf('&n=3') < 0) {
  const i = h.indexOf('function refreshChart');
  const key = "&tf=' + tf)";
  const j = h.indexOf(key, i);
  if (j > -1) {
    h = h.slice(0, j) + "&tf=' + tf + '&n=3')" + h.slice(j + key.length);
    console.log('OK n=3');
  } else console.log('MISS url');
}
if (h.indexOf('setInterval(refreshChart,3000)') > -1) h = h.replace('setInterval(refreshChart,3000)', 'setInterval(refreshChart,1000)');
if (h.indexOf('setInterval(pollPrice,3000)') > -1) h = h.replace('setInterval(pollPrice,3000)', 'setInterval(pollPrice,1000)');
if (h.indexOf('setInterval(pollPrice, 3000)') > -1) h = h.replace('setInterval(pollPrice, 3000)', 'setInterval(pollPrice, 1000)');
fs.writeFileSync('public/index.html', h);
console.log('DONE');
