const fs = require('fs');
let s = fs.readFileSync('public/index.html', 'utf8');
if (s.indexOf('AI busy, please retry') > -1) { console.log('already'); process.exit(0); }
const TAG = [
'<script>',
'(function(){',
'  var f = window.fetch;',
'  window.fetch = function(u, o){',
"    var isA = String(u).indexOf('/api/analyze') > -1;",
'    return f.apply(this, arguments).then(function(r){',
"      if (isA && r.status >= 500) throw new Error('AI busy, please retry');",
'      return r;',
'    }, function(err){',
"      if (isA) throw new Error('AI busy, please retry');",
'      throw err;',
'    });',
'  };',
'})();',
'</script>'
].join(String.fromCharCode(10)) + String.fromCharCode(10);
const i = s.lastIndexOf('</body>');
if (i < 0) { console.log('MISS'); process.exit(1); }
s = s.slice(0, i) + TAG + s.slice(i);
fs.writeFileSync('public/index.html', s);
console.log('OK');
