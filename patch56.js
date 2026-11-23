const fs = require('fs');
let s = fs.readFileSync('server.js', 'utf8');
const A = "const u = await fetch(SB_URL + '/rest/v1/' + path";
if (s.indexOf(A) < 0) { console.log('MISS'); process.exit(1); }
s = s.replace(A, "const r = await fetch(SB_URL + '/rest/v1/' + path");
fs.writeFileSync('server.js', s);
console.log('OK sbGet r');
