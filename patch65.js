const fs = require('fs');
const log = [];
function L(s){ log.push(s); console.log(s); }

const AP = 'lib/analyze.js';
let a = fs.readFileSync(AP, 'utf8');
fs.copyFileSync(AP, AP + '.bak65');

if (a.indexOf('SYS_RULES') > -1) {
  L('analyze: already patched, skip');
} else {
  const hits = a.match(/system:\s*SYS\b/g);
  if (!hits || hits.length !== 1) {
    L('analyze MISS: system: SYS count=' + (hits ? hits.length : 0));
  } else {
    a = a.replace(/system:\s*SYS\b/, 'system: SYS + SYS_RULES');
    const RULES = [
      '',
      'const SYS_RULES = `',
      'DIRECTION RULE (highest priority, overrides everything above):',
      '- Return WAIT only when the chart is truly unreadable: heavy chop with no structure, price stuck mid-range with no level near, or high impact news inside 15 minutes.',
      '- Otherwise you MUST choose BUY or SELL. Never answer WAIT just because you are unsure.',
      '- Choose direction from H4 and H1 trend first, then M15/M5 structure (higher highs, lower lows, break of structure). Bullish higher timeframes = BUY. Bearish = SELL.',
      '- If higher timeframes disagree, follow the direction price is reacting to on M15 right now and make the setup tighter and more conservative.',
      '- ENTRY is always a LIMIT order, never market:',
      '  BUY  -> entry = buy limit at the nearest pullback support below current price.',
      '  SELL -> entry = sell limit at the nearest rally resistance above current price.',
      '- Always fill stop_loss, tp1, tp2 and risk_reward so the plan is complete.',
      '- In reason write 1-2 short plain sentences: the direction, why, and what price must do first. No technical jargon.',
      '- Only use confidence below 40 when you are close to calling WAIT.',
      '`;',
      ''
    ].join('\n');
    a = a + '\n' + RULES;
    fs.writeFileSync(AP, a, 'utf8');
    L('analyze OK: rules added + system wired');
  }
}

const HP = 'public/index.html';
let h = fs.readFileSync(HP, 'utf8');
fs.copyFileSync(HP, HP + '.bak65');

let start = h.indexOf('function plainBox');
if (start < 0) { start = h.indexOf('plainBox = function'); }
if (start < 0) {
  L('html MISS: plainBox not found');
} else {
  const pOpen = h.indexOf('(', start);
  const pClose = h.indexOf(')', pOpen);
  const params = h.slice(pOpen + 1, pClose).trim();
  const pname = (params.split(',')[0] || 'o').trim() || 'o';
  const bOpen = h.indexOf('{', pClose);
  let depth = 0, i = bOpen;
  for (; i < h.length; i++) {
    if (h[i] === '{') depth++;
    else if (h[i] === '}') { depth--; if (depth === 0) break; }
  }
  const body = [
    'function plainBox(' + params + '){',
    ' try{',
    '  var P = ' + pname + ';',
    "  if(!P) return '';",
    '  var sig = P.signal || P;',
    "  var s = String(sig.signal || sig.dir || sig.action || (typeof sig === 'string' ? sig : '')).toUpperCase();",
    "  if(s.indexOf('BUY') > -1) s = 'BUY';",
    "  else if(s.indexOf('SELL') > -1) s = 'SELL';",
    "  else if(s.indexOf('WAIT') > -1) s = 'WAIT';",
    "  else return '';",
    "  var r = String(sig.reason || sig.why || sig.note || P.reason || '').trim();",
    "  r = r.replace(/[\\r\\n\\t]+/g, ' ').replace(/\\s{2,}/g, ' ').replace(/[`*_#>]/g, '').trim();",
    "  if(r.length > 300) r = r.slice(0, 297).replace(/[ ,;]$/, '') + '...';",
    '  var e = Number(sig.entry || 0) || 0;',
    "  var head = '';",
    "  if(s === 'BUY') head = 'Plan: buy limit near ' + (e ? e.toFixed(2) : 'the pullback level') + '. ';",
    "  if(s === 'SELL') head = 'Plan: sell limit near ' + (e ? e.toFixed(2) : 'the rally level') + '. ';",
    '  if(!r){',
    "    if(s === 'WAIT') r = 'Chart is unclear right now. Wait for a cleaner setup, then analyze again.';",
    "    else r = 'Setup found. Wait for price to reach the entry level before taking it.';",
    '  }',
    "  var cls = s === 'BUY' ? 'p-buy' : (s === 'SELL' ? 'p-sell' : 'p-wait');",
    "  return '<div class=\"plain ' + cls + '\">' + head + r + '</div>';",
    " }catch(_){ return ''; }",
    '}'
  ].join('\n');
  h = h.slice(0, start) + body + h.slice(end);
  const CSS = '.plain{margin:12px 0;padding:12px 14px;border-radius:10px;background:#141a22;border:1px solid #24303d;color:#c8d3de;font-size:14px;line-height:1.6}.plain.p-buy{border-left:3px solid #1f9d63}.plain.p-sell{border-left:3px solid #c9453f}.plain.p-wait{border-left:3px solid #b98a2a}';
  if (/\.plain\s*\{/.test(h)) { h = h.replace(/\.plain\s*\{[^}]*\}/g, CSS); }
  else if (h.indexOf('</style>') > -1) { h = h.replace('</style>', CSS + '\n</style>'); }
  fs.writeFileSync(HP, h, 'utf8');
  L('html OK: plainBox rewritten, dark CSS applied');
}

console.log('---');
if (log.join(' ').indexOf('MISS') > -1) console.log('HAS-MISS'); else console.log('ALL-OK');