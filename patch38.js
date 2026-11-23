const fs = require('fs');
let h = fs.readFileSync('public/index.html', 'utf8');
if (h.indexOf('setInterval(loadChart') > -1) { console.log('already'); process.exit(0); }
const A = 'setInterval(refreshTick, 5000);';
if (h.indexOf(A) < 0) { console.log('MISS'); process.exit(1); }
h = h.replace(A, 'setInterval(loadChart, 15000);');
fs.writeFileSync('public/index.html', h);
console.log('OK chart refresh 15s');
