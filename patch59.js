const fs = require('fs');
const NL = String.fromCharCode(10);
let n = 0;

let c = fs.readFileSync('lib/card.js', 'utf8');
const A = "const sharp = require('sharp');";
if (c.indexOf('_sharp') < 0 && c.indexOf(A) > -1) {
  c = c.replace(A, "let _sharp = null;" + NL + "function sharp(buf) { if (!_sharp) _sharp = require('sharp'); return _sharp(buf); }");
  fs.writeFileSync('lib/card.js', c);
  n++;
  console.log('card lazy sharp');
}

let s = fs.readFileSync('lib/scalp.js', 'utf8');
if (s.indexOf('maxTokens || 6000') > -1) { s = s.replace('maxTokens || 6000', 'maxTokens || 2500'); n++; }
if (s.indexOf('postRetry(SYS, text, 6000, 2)') > -1) { s = s.replace('postRetry(SYS, text, 6000, 2)', 'postRetry(SYS, text, 2500, 2)'); n++; }
fs.writeFileSync('lib/scalp.js', s);
console.log('patched ' + n);
