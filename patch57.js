const fs = require('fs');
const NL = String.fromCharCode(10);

let s = fs.readFileSync('server.js', 'utf8');
const A = "async function checkKey(code) {";
if (s.indexOf('OPEN_MODE') < 0 && s.indexOf(A) > -1) {
  s = s.replace(A, A + NL + "  /* OPEN_MODE: bypass */ return { ok: true, plan: 'open', expires_at: '2099-01-01T00:00:00Z' };");
  fs.writeFileSync('server.js', s);
  console.log('server open');
} else console.log('server skip');

['public/scanner.html', 'public/scalp.html'].forEach(function (f) {
  let h = fs.readFileSync(f, 'utf8');
  if (h.indexOf('if (!KEY) showKey();') > -1) {
    h = h.replace('if (!KEY) showKey();', '/* open mode */');
    fs.writeFileSync(f, h);
    console.log(f + ' OK');
  } else console.log(f + ' skip');
});
