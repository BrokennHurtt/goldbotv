const fs = require('fs');
let s = fs.readFileSync('public/index.html', 'utf8');
if (s.indexOf('setInterval(loadChart') > -1) { console.log('already'); process.exit(0); }
let i = s.indexOf('setInterval(pollNews');
let how = 'before pollNews';
if (i < 0) { i = s.lastIndexOf('</script>'); how = 'before </script>'; }
if (i < 0) { console.log('MISS'); process.exit(1); }
s = s.slice(0, i) + 'setInterval(loadChart,15000);' + s.slice(i);
fs.writeFileSync('public/index.html', s);
console.log('OK inserted ' + how);
