const fs = require('fs');
let s = fs.readFileSync('public/index.html', 'utf8');
const A = "localStorage.getItem(\"pujix_key\")||''";
const B = "(localStorage.getItem('pujix_key')||localStorage.getItem('xau_key')||localStorage.getItem('accessKey')||'')";
let n = 0;
if (s.indexOf(A) > -1) { s = s.replace(A, B); n++; }
if (s.indexOf("localStorage.getItem('pujix_key')") < 0) { console.log('MISS'); process.exit(1); }
fs.writeFileSync('public/index.html', s);
console.log('index patched ' + n);

let k = fs.readFileSync('public/keypaste.js', 'utf8');
if (k.indexOf('function save') < 0) {
  k = k.replace("  setInterval(bind, 800);", [
'  function save(v) {',
"    if (!v) return;",
"    ['pujix_key', 'xau_key', 'accessKey'].forEach(function (n) { try { localStorage.setItem(n, v); } catch (e) {} });",
'  }',
"  document.addEventListener('input', function (e) {",
"    var t = e.target;",
"    if (t && t.id && ['keyInput', 'kwp', 'kinput', 'accessKey'].indexOf(t.id) > -1) save(t.value.trim());",
'  }, true);',
'  setInterval(bind, 800);'
  ].join(String.fromCharCode(10)));
  k = k.replace("if (t) { inp.value = t.trim(); inp.dispatchEvent(new Event('input', { bubbles: true })); }",
    "if (t) { inp.value = t.trim(); save(inp.value); inp.dispatchEvent(new Event('input', { bubbles: true })); }");
  k = k.replace("if (t) { e.preventDefault(); inp.value = t.trim(); }",
    "if (t) { e.preventDefault(); inp.value = t.trim(); save(inp.value); }");
  fs.writeFileSync('public/keypaste.js', k);
  console.log('keypaste patched');
}
