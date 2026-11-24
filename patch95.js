const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before95');
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
function sub(o,n,tag){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+tag); } else { console.log('MISS '+tag); } }
sub("+ ' C' + c.c).join('\\n');","+ ' C' + c.c + ' V' + (c.v || 0)).join('\\n');",'volume in candles');
sub("'Last 40 candles (oldest to newest):","'Last 60 candles (oldest to newest):",'label 60');
const OLD="  userText = userText + '\\n\\n' + ((h4 && h4.length) ? block('H4 MACRO (higher timeframe filter)', h4, metrics(h4)) : '') + '\\n\\n' + swingLines(m15, h1);";
const L1="  var _h = new Date().getUTCHours(); var _ses = _h < 7 ? 'ASIA (quiet)' : (_h < 12 ? 'LONDON (active)' : (_h < 21 ? 'LONDON and NEW YORK overlap (most active)' : 'NEW YORK late (thinning)'));";
const L2="  userText = userText + '\\n\\nSESSION: ' + _ses + ' UTC ' + _h + 'h\\n\\n' + ((h4 && h4.length) ? block('H4 MACRO (higher timeframe filter)', h4, metrics(h4)) : '') + '\\n\\n' + swingLines(m15, h1);";
sub(OLD, L1+NL+L2, 'session line');
fs.writeFileSync(P,a,'utf8');
console.log('done');