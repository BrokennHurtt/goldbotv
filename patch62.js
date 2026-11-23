const fs = require('fs');
let s = fs.readFileSync('lib/scalp.js', 'utf8');
let n = 0;
if (s.indexOf("'M5', 300") > -1) { s = s.replace("'M5', 300", "'M5', 150"); n++; }
if (s.indexOf("'M15', 300") > -1) { s = s.replace("'M15', 300", "'M15', 150"); n++; }
if (s.indexOf('c.slice(-15)') > -1) { s = s.replace('c.slice(-15)', 'c.slice(-10)'); n++; }
fs.writeFileSync('lib/scalp.js', s);
console.log('scalp ' + n);

let d = fs.readFileSync('Dockerfile', 'utf8');
if (d.indexOf('max-old-space-size') < 0) {
  d = d.replace(' node server.js', ' node --max-old-space-size=360 server.js');
  fs.writeFileSync('Dockerfile', d);
  console.log('heap flag ok');
}
