const fs = require('fs');
const NL = String.fromCharCode(10);
let s = fs.readFileSync('public/index.html', 'utf8');
if (s.indexOf('plainBox') > -1) { console.log('already'); process.exit(0); }

const CSS = '<style>.plain{margin:8px 0 12px;padding:10px 12px;border:1px solid #2a3442;border-radius:10px;background:#0b0f14;font-size:13px;line-height:1.5;color:#dfe7f1}</style>' + NL;
const hi = s.lastIndexOf('</head>');
if (hi > -1) s = s.slice(0, hi) + CSS + s.slice(hi);

if (s.indexOf('apply(d);') < 0) { console.log('MISS apply'); process.exit(1); }
s = s.replace('apply(d);', 'apply(d);plainBox(d);');

const FN = [
'<script>',
'function plainBox(s){',
"  var err = document.getElementById('err');",
"  if (!err || !err.parentNode) return;",
"  var box = document.getElementById('plain');",
"  if (!box) { box = document.createElement('div'); box.id = 'plain'; box.className = 'plain'; err.parentNode.insertBefore(box, err.nextSibling); }",
"  var v = String(s.verdict || '').toUpperCase();",
"  var nums = (String(s.rationale || '') + ' ' + String(s.invalidation || '')).match(/\\d+\\.\\d+/g) || [];",
'  var a = nums[0] || null, b = nums[1] || null;',
"  var t = '';",
"  if (v === 'BUY') t = 'You can buy near ' + (s.entry_low ? Number(s.entry_low).toFixed(2) : (a || 'the level')) + '. Stop if price goes below ' + (Number(s.stop_loss) ? s.stop_loss : (b || 'the level')) + '.';",
"  else if (v === 'SELL') t = 'You can sell near ' + (s.entry_low ? Number(s.entry_low).toFixed(2) : (a || 'the level')) + '. Stop if price goes above ' + (Number(s.stop_loss) ? s.stop_loss : (b || 'the level')) + '.';",
"  else t = 'Not yet. Wait until price goes above ' + (a || 'the level') + ' or below ' + (b || 'the level') + ', then analyze again.';",
'  box.textContent = t;',
'}',
'</script>'
].join(NL) + NL;
const bi = s.lastIndexOf('</body>');
s = s.slice(0, bi) + FN + s.slice(bi);
fs.writeFileSync('public/index.html', s);
console.log('OK plain box');
