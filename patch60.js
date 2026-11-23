const fs = require('fs');
let s = fs.readFileSync('Dockerfile', 'utf8');
const A = 'PYTHONUNBUFFERED=1 python3 bot.py >/tmp/bot.log 2>&1 & ';
if (s.indexOf(A) > -1) { s = s.replace(A, ''); console.log('cmd cleaned'); }
if (s.indexOf(' python-telegram-bot') > -1) { s = s.replace(' python-telegram-bot', ''); console.log('pip cleaned'); }
fs.writeFileSync('Dockerfile', s);
