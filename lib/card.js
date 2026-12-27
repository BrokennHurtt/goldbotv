let _sharp = null;
function sharp(buf) { if (!_sharp) _sharp = require('sharp'); _sharp.cache(false); return _sharp(buf); }

function esc(s){
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function chartSvg(candles, x0, y0, w, h, lines) {
  if (!candles || candles.length < 5) return '';
  var cs = candles.slice(-60);
  var mn = Infinity, mx = -Infinity;
  cs.forEach(function(c){ if (c.l < mn) mn = c.l; if (c.h > mx) mx = c.h; });
  var pad = (mx - mn) * 0.14 || 1;
  mn -= pad; mx += pad;
  function Y(v){ return y0 + (mx - v) / (mx - mn) * h; }
  var cw = w / cs.length;
  var s = '';

  for (var g = 0; g <= 4; g++) {
    var yy = y0 + (h / 4) * g;
    s += '<line x1="'+x0+'" y1="'+yy+'" x2="'+(x0+w)+'" y2="'+yy+'" stroke="#161616" stroke-width="1"/>';
  }

  cs.forEach(function(c, i){
    var cx = x0 + i * cw + cw / 2;
    var up = c.c >= c.o;
    var col = up ? '#3ddc84' : '#ef5f6d';
    s += '<line x1="'+cx+'" y1="'+Y(c.h)+'" x2="'+cx+'" y2="'+Y(c.l)+'" stroke="'+col+'" stroke-width="1.6"/>';
    var y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c));
    s += '<rect x="'+(cx - cw*0.33)+'" y="'+y1+'" width="'+(cw*0.66)+'" height="'+Math.max(1.6, y2-y1)+'" fill="'+col+'"/>';
  });

  var lv = [];
  lines.forEach(function(L){
    if (!isFinite(L.v)) return;
    var yy = Y(L.v);
    var edge = '';
    if (L.v > mx) { yy = y0 + 10; edge = ' ^'; }
    else if (L.v < mn) { yy = y0 + h - 10; edge = ' v'; }
    if (yy < y0 - 3 || yy > y0 + h + 3) return;
    lv.push({ y: yy, c: L.c, t: L.t + edge, edge: !!edge });
  });
  lv.forEach(function(o){
    s += '<line x1="'+x0+'" y1="'+o.y+'" x2="'+(x0+w)+'" y2="'+o.y+'" stroke="'+o.c+'" stroke-width="2" stroke-dasharray="'+(o.edge?'3 5':'9 7')+'" opacity="0.95"/>';
  });
  lv.sort(function(a,b){ return a.y - b.y; });
  for (var k = 1; k < lv.length; k++) {
    if (lv[k].y - lv[k-1].y < 24) lv[k].y = lv[k-1].y + 24;
  }
  lv.forEach(function(o){
    s += '<rect x="'+(x0+w+6)+'" y="'+(o.y-11)+'" width="66" height="22" rx="4" fill="'+o.c+'" opacity="0.2"/>';
    s += '<text x="'+(x0+w+11)+'" y="'+(o.y+5)+'" fill="'+o.c+'" font-size="12" font-weight="700" font-family="DejaVu Sans, sans-serif">'+esc(o.t)+'</text>';
  });

  return s;
}

async function makeCard(s){
  var W=800, H=940;
  var scannerCard = s.scannerCard === true;
  var badgeX = scannerCard ? 258 : 150;
  var v = String(s.verdict || '').toUpperCase();
  var col = v === 'BUY' ? '#3ddc84' : v === 'SELL' ? '#ef5f6d' : '#e8b64c';
  var conf = Math.max(0, Math.min(100, Number(s.confidence) || 0));
  var dash = (163.4 * conf / 100).toFixed(1);

  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'">';
  svg += '<rect width="'+W+'" height="'+H+'" fill="#0a0a0a"/>';

  svg += '<rect width="'+W+'" height="72" fill="#111111"/>';
  svg += '<rect x="28" y="31" width="10" height="10" rx="2" fill="#3ddc84"/>';
  svg += '<text x="48" y="42" fill="#e6edf7" font-size="20" font-weight="700" font-family="DejaVu Sans, sans-serif" letter-spacing="2">'+esc(scannerCard?s.strategyName:'PUJIX')+'</text>';
  svg += '<rect x="'+badgeX+'" y="24" width="104" height="26" rx="5" fill="#1a2430"/>';
  svg += '<text x="'+(badgeX+52)+'" y="42" fill="#3ddc84" font-size="14" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+esc(s.symbol||'XAUUSD')+'</text>';
  svg += '<text x="'+(W-28)+'" y="42" fill="#5b6879" font-size="14" text-anchor="end" font-family="DejaVu Sans, sans-serif">'+esc(s.time||'')+'</text>';

  svg += '<text x="40" y="160" fill="'+col+'" font-size="70" font-weight="700" font-family="DejaVu Sans, sans-serif">'+esc(v)+'</text>';
  svg += '<text x="42" y="194" fill="#a9b7c9" font-size="18" font-family="DejaVu Sans, sans-serif">'+conf+'% confidence</text>';
  svg += '<text x="42" y="222" fill="#5b6879" font-size="14" font-family="DejaVu Sans, sans-serif">'+esc(scannerCard?[s.setupName,s.scanner].filter(Boolean).join(' · '):s.scanner||'')+(s.rr?' · R:R '+esc(s.rr):'')+'</text>';

  svg += '<circle cx="680" cy="160" r="50" fill="none" stroke="#1c1c1c" stroke-width="10"/>';
  svg += '<circle cx="680" cy="160" r="50" fill="none" stroke="'+col+'" stroke-width="10" stroke-linecap="round" stroke-dasharray="'+dash+' 163.4" transform="rotate(-90 680 160)"/>';
  svg += '<text x="680" y="169" fill="#e6edf7" font-size="25" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+conf+'</text>';

  svg += '<line x1="28" y1="256" x2="'+(W-28)+'" y2="256" stroke="#1c1c1c" stroke-width="1"/>';

  var cells = [
    ['ENTRY', s.entry || '—', '#e8b64c'],
    ['STOP LOSS', s.sl || '—', '#ef5f6d'],
    ['TP 1', s.tp1 || '—', '#3ddc84'],
    scannerCard ? ['R:R', s.rr || '—', '#e6edf7'] : ['TP 2', s.tp2 || '—', '#3ddc84']
  ];
  for (var i=0;i<4;i++){
    var cx = 40 + (i%2)*370;
    var cy = 300 + Math.floor(i/2)*96;
    svg += '<text x="'+cx+'" y="'+cy+'" fill="#4b5869" font-size="12" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">'+cells[i][0]+'</text>';
    svg += '<text x="'+cx+'" y="'+(cy+32)+'" fill="'+cells[i][2]+'" font-size="26" font-weight="700" font-family="DejaVu Sans, sans-serif">'+esc(cells[i][1])+'</text>';
  }

  svg += '<line x1="28" y1="470" x2="'+(W-28)+'" y2="470" stroke="#1c1c1c" stroke-width="1"/>';

  var lines = [
    { v: Number(s.slRaw), c: '#ef5f6d', t: 'STOP' },
    { v: Number(s.entryRaw), c: '#e8b64c', t: 'ENTRY' },
    { v: Number(s.tp1Raw), c: '#3ddc84', t: 'TP1' },
    { v: Number(s.tp2Raw), c: '#3ddc84', t: 'TP2' }
  ];
  svg += chartSvg(s.candles, 28, 492, 676, 268, scannerCard ? lines.slice(0,3) : lines);

  svg += '<text x="40" y="800" fill="#e8b64c" font-size="11" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">H1</text>';
  svg += '<text x="40" y="824" fill="#a9b7c9" font-size="16" font-family="DejaVu Sans, sans-serif">'+esc(s.h1||'—')+'</text>';
  svg += '<text x="40" y="850" fill="#e8b64c" font-size="11" letter-spacing="1.5" font-family="DejaVu Sans, sans-serif">M15</text>';
  svg += '<text x="40" y="874" fill="#a9b7c9" font-size="16" font-family="DejaVu Sans, sans-serif">'+esc(s.m15||'—')+'</text>';

  svg += '<rect y="'+(H-50)+'" width="'+W+'" height="50" fill="#111111"/>';
  svg += '<rect x="28" y="'+(H-36)+'" width="92" height="22" rx="11" fill="#241d0e"/>';
  svg += '<text x="74" y="'+(H-20)+'" fill="#e8b64c" font-size="11" font-weight="700" text-anchor="middle" font-family="DejaVu Sans, sans-serif">'+esc(s.session||'—')+'</text>';
  svg += '<text x="'+(W-28)+'" y="'+(H-20)+'" fill="#4b5869" font-size="12" text-anchor="end" font-family="DejaVu Sans, sans-serif">'+esc(scannerCard?s.strategyName:'PUJIX GOLD · ENGINE')+'</text>';

  svg += '</svg>';

  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { makeCard: makeCard };