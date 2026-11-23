const fs = require('fs');
const NL = String.fromCharCode(10);
const RX = '/http 5|502|503|504|500|unexpected token|failed to fetch|aborted|busy|network/i';

let s = fs.readFileSync('public/index.html', 'utf8');
const A = "$err.textContent='Error: '+e.message;";
if (s.indexOf('AI busy') < 0 && s.indexOf(A) > -1) {
  s = s.replace(A, "var _m=String(e.message||'');if(" + RX + ".test(_m))_m='AI busy, please retry';$err.textContent='Error: '+_m;");
  fs.writeFileSync('public/index.html', s);
  console.log('index OK');
} else console.log('index skip');

let p = fs.readFileSync('public/scalp.html', 'utf8');
const B = "  } catch (e) {" + NL + "    toast(e.message);" + NL + "    setPill('IDLE', '');";
if (p.indexOf('AI busy') < 0 && p.indexOf(B) > -1) {
  const B2 = "  } catch (e) {" + NL + "    var _m=String(e.message||'');if(" + RX + ".test(_m))_m='AI busy, please retry';toast(_m);" + NL + "    setPill('IDLE', '');";
  p = p.replace(B, B2);
  fs.writeFileSync('public/scalp.html', p);
  console.log('scalp OK');
} else console.log('scalp skip');

let q = fs.readFileSync('public/scanner.html', 'utf8');
const C = "} else { toast(f + ': ' + (j.error || 'error')); }";
if (q.indexOf('AI busy') < 0 && q.indexOf(C) > -1) {
  q = q.replace(C, "} else { var _e=String(j.error||'error');if(" + RX + ".test(_e))_e='AI busy, please retry';toast(f + ': ' + _e); }");
  fs.writeFileSync('public/scanner.html', q);
  console.log('scanner OK');
} else console.log('scanner skip');
