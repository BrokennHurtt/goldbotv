const fs = require('fs');
let s = fs.readFileSync('Dockerfile', 'utf8');
if (s.indexOf('bot.py') < 0) { console.log('already'); process.exit(0); }
s = s.replace(/PYTHONUNBUFFERED=1 python3 bot\.py[^&]*&&\s*/, '');
fs.writeFileSync('Dockerfile', s);
console.log('bot ref:', s.indexOf('bot.py'));
