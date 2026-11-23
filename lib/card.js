let _sharp = null;
function sharp(buf) { if (!_sharp) _sharp = require('sharp'); _sharp.cache(false); return _sharp(buf); }

function esc(s){
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function num(v,d){
  if (v == null || !isFinite(v)) return '—';
  return Number(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
}

async function makeCard(s){
  var W=800, H=760;
  var v = String(s.verdict || '').toUpperCase();
  var col = v === 'BUY' ? '#3ddc84' : v === 'SELL' ? '#ef5f6d' : '#e8b64c';
  var conf = Math.max(0, Math.min(100, Number(s.confidence) || 0));
  var dash = (163.4 * conf / 100).toFixed(1);
  var dec = s.decimals == null ? 2 : s.decimals;

  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'">';
  svg += '<rect width="'+W+'" height="'+H+'" fill="#0a0a0a"/>';

  // header
  svg += '<rect width="'+W+'" height="72" fill="#111111"/>';
  svg += '<rect x="28" y="31" width="10" height="10" rx="2" fill="#3ddc84"/>';
  svg += '<text x="48" y="42" fill="#e6edf7" font-size="20" font-weight="700" font-family="DejaVu Sans, sans-serif" letter-spacing="2">PUJIX</text>';
  svg += '<rect x="150" y="24" width="104" height="26" rx="5" fill="#1a2430"/>';
  svg += '<text x="202" y="42" fill="#3ddc84" font-size="14" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+esc(s.symbol||'XAUUSD')+'</text>';
  svg += '<text x="'+(W-28)+'" y="42" fill="#5b6879" font-size="14" text-anchor="end" font-family="DejaVu Sans, sans-serif">'+esc(s.time||'')+'</text>';

  // hero
  svg += '<text x="40" y="170" fill="'+col+'" font-size="76" font-weight="700" font-family="DejaVu Sans, sans-serif">'+esc(v)+'</text>';
  svg += '<text x="42" y="206" fill="#a9b7c9" font-size="19" font-family="DejaVu Sans, sans-serif">'+conf+'% confidence</text>';
  svg += '<text x="42" y="236" fill="#5b6879" font-size="15" font-family="DejaVu Sans, sans-serif">'+esc(s.scanner||'')+(s.rr?' · R:R '+esc(s.rr):'')+'</text>';

  // ring
  svg += '<circle cx="680" cy="170" r="52" fill="none" stroke="#1c1c1c" stroke-width="10"/>';
  svg += '<circle cx="680" cy="170" r="52" fill="none" stroke="'+col+'" stroke-width="10" stroke-linecap="round" stroke-dasharray="'+dash+' 163.4" transform="rotate(-90 680 170)"/>';
  svg += '<text x="680" y="180" fill="#e6edf7" font-size="26" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+conf+'</text>';

  // divider
  svg += '<line x1="28" y1="268" x2="'+W-28+'" y2="268" stroke="#1c1c1c" stroke-width="1"/>';

  // levels 2x2
  var cells = [
    ['ENTRY', s.entry || '—', '#e8b64c'],
    ['STOP LOSS', s.sl || '—', '#ef5f6d'],
    ['TP 1', s.tp1 || '—', '#3ddc84'],
    ['TP 2', s.tp2 || '—', '#3ddc84']
  ];
  for (var i=0;i<4;i++){
    var cx = 40 + (i%2)*370;
    var cy = 316 + Math.floor(i/2)*104;
    svg += '<text x="'+cx+'" y="'+cy+'" fill="#4b5869" font-size="12" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">'+cells[i][0]+'</text>';
    svg += '<text x="'+cx+'" y="'+(cy+34)+'" fill="'+cells[i][2]+'" font-size="26" font-weight="700" font-family="DejaVu Sans, sans-serif">'+esc(cells[i][1])+'</text>';
  }

  svg += '<line x1="28" y1="540" x2="'+W-28+'" y2="540" stroke="#1c1c1c" stroke-width="1"/>';

  // text blocks
  svg += '<text x="40" y="582" fill="#e8b64c" font-size="12" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">H1</text>';
  svg += '<text x="40" y="610" fill="#a9b7c9" font-size="17" font-family="DejaVu Sans, sans-serif">'+esc(s.h1||'—')+'</text>';
  svg += '<text x="40" y="654" fill="#e8b64c" font-size="12" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">M15</text>';
  svg += '<text x="40" y="682" fill="#a9b7c9" font-size="17" font-family="DejaVu Sans, sans-serif">'+esc(s.m15||'—')+'</text>';

  // footer
  svg += '<rect y="'+H-56+'" width="'+W+'" height="56" fill="#111111"/>';
  svg += '<rect x="28" y="'+(H-40)+'" width="92" height="24" rx="12" fill="#241d0e"/>';
  svg += '<text x="74" y="'+(H-23)+'" fill="#e8b64c" font-size="12" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+esc(s.session||'—')+'</text>';
  svg += '<text x="'+(W-28)+'" y="'+(H-23)+'" fill="#4b5869" font-size="12" text-anchor="end" font-family="DejaVu Sans, sans-serif">PUJIX GOLD · AI SIGNAL</text>';

  svg += '</svg>';

  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { makeCard: makeCard };
