const fs = require('fs');
let s = fs.readFileSync('lib/analyze.js', 'utf8');
const a = s.indexOf('SYS = `');
if (a < 0) { console.log('MISS SYS'); process.exit(1); }
const b = s.indexOf('`;', a);
if (b < 0) { console.log('MISS end'); process.exit(1); }
const np = fs.readFileSync('newprompt.txt', 'utf8').replace(/\r/g, '').trim();
s = s.slice(0, a) + 'SYS = `' + np + '`;' + s.slice(b + 2);
fs.writeFileSync('lib/analyze.js', s);
console.log('OK prompt replaced');
