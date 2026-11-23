const fs = require('fs');
const TAG = '<script src="/keypaste.js"></script>' + String.fromCharCode(10);
['public/index.html', 'public/scanner.html', 'public/scalp.html'].forEach(function (f) {
  let s = fs.readFileSync(f, 'utf8');
  if (s.indexOf('keypaste.js') > -1) { console.log(f + ' already'); return; }
  const i = s.lastIndexOf('</body>');
  if (i < 0) { console.log(f + ' MISS'); return; }
  s = s.slice(0, i) + TAG + s.slice(i);
  fs.writeFileSync(f, s);
  console.log(f + ' OK');
});
