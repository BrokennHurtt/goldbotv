const fs = require('fs');
let s = fs.readFileSync('public/index.html', 'utf8');
if (/setInterval\(loadChart/.test(s)) { console.log('already'); process.exit(0); }
if (!/refreshTick/.test(s)) { console.log('no refreshTick'); process.exit(1); }
let done = false;
s = s.replace(/setInterval\(refreshTick,\s*5000\);/, 'setInterval(refreshTick,5000);setInterval(loadChart,15000);');
if (/setInterval\(loadChart/.test(s)) done = true;
if (!done) {
  s = s.replace(/setInterval\(refreshTick[^)]*\)/, function (m) { return m + ';setInterval(loadChart,15000)'; });
  done = /setInterval\(loadChart/.test(s);
}
if (!done) { console.log('FAIL'); process.exit(1); }
fs.writeFileSync('public/index.html', s);
console.log('OK added loadChart interval');
