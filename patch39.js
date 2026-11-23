const fs = require('fs');
let h = fs.readFileSync('public/index.html', 'utf8');
if (h.indexOf('refreshTick') < 0) { console.log('no refreshTick found'); process.exit(1); }
h = h.split('refreshTick').join('loadChart');
fs.writeFileSync('public/index.html', h);
console.log('OK refreshTick -> loadChart');
