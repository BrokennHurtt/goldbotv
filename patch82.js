const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before82');
function sub(o,n,tag){ if(a.indexOf(o)>-1){ a=a.split(o).join(n); console.log('OK  '+tag); return true; } console.log('MISS '+tag); return false; }
sub('candles.slice(-40)','candles.slice(-60)','candles 40->60');
sub("getCandlesCached(symbol, 'H1', 120, 300000)","getCandlesCached(symbol, 'H1', 120, 300000), getCandlesCached(symbol, 'H4', 120, 900000)",'H4 fetch');
if(a.indexOf('h4] = pair')<0){
  const m=a.match(/(\[[^\]]*\])(\s*=\s*pair\s*;)/);
  if(m){ a=a.replace(m[0], m[1].slice(0,-1)+', h4]'+m[2]); console.log('OK  destructure h4'); }
  else console.log('MISS destructure');
} else console.log('OK  destructure already');
const L=a.split(/\r?\n/);
const NL=a.indexOf('\r\n')>-1?'\r\n':'\n';
let idx=L.findIndex(x=>x.includes('await post(') && x.includes('analysis'));
if(idx<0){ console.log('MISS post anchor'); }
else {
  L.splice(idx,0,
    "  userText = userText + '\\n\\n' + ((typeof h4 !== 'undefined' && h4 && h4.length) ? block('H4 MACRO (higher timeframe filter)', h4, metrics(h4)) : '') + '\\n\\n' + swingLines(m15, h1);"
  );
  a=L.join(NL);
  console.log('OK  inserted H4+levels before post');
}
a = a + NL + [
'function swingLines(m15, h1) {',
'  function sw(cs, n) {',
'    const out = [];',
'    for (let i = 2; i < cs.length - 2; i++) {',
'      const c = cs[i];',
'      if (c.h >= cs[i-1].h && c.h >= cs[i-2].h && c.h >= cs[i+1].h && c.h >= cs[i+2].h) out.push(c.h);',
'      if (c.l <= cs[i-1].l && c.l <= cs[i-2].l && c.l <= cs[i+1].l && c.l <= cs[i+2].l) out.push(c.l);',
'    }',
'    return out.slice(-n);',
'  }',
'  const hs = sw(m15, 4), ls = sw(m15, 4), hh = sw(h1, 3), ll = sw(h1, 3);',
'  return \'NUMERIC LEVELS (use these exact numbers, never invent)\' + String.fromCharCode(10) +',
'    \'M15 swing highs: \' + hs.join(\', \') + String.fromCharCode(10) +',
'    \'M15 swing lows: \' + ls.join(\', \') + String.fromCharCode(10) +',
'    \'H1 swing highs: \' + hh.join(\', \') + String.fromCharCode(10) +',
'    \'H1 swing lows: \' + ll.join(\', \') + String.fromCharCode(10) +',
'    \'Typical gold spread: about 0.30 points. Include this cost when judging R:R.\';',
'}',
''
].join(NL);
fs.writeFileSync(P,a,'utf8');
console.log('done');