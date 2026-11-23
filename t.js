const s = require('fs').readFileSync('public/index.html', 'utf8');
const i = s.indexOf('err2');
console.log(i);
console.log(JSON.stringify(s.slice(Math.max(0, i - 300), i + 60)));
