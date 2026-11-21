(function(){
  var st = document.createElement('style');
  st.textContent = '#newsStrip{background:#0a0a0a;border-top:1px solid #1c1c1c;padding:12px 14px}' +
    '#newsStrip .nh{display:flex;align-items:center;gap:8px;margin-bottom:10px}' +
    '#newsStrip .nh span{font-size:9.5px;letter-spacing:.11em;color:#e8b64c;font-weight:600}' +
    '#newsStrip .nh i{font-size:8.5px;font-weight:700;padding:2px 8px;border-radius:20px;background:#12241a;color:#3ddc84;border:1px solid #22452f;font-style:normal}' +
    '#newsStrip .ng{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}' +
    '#newsStrip .nc{background:#0f0f0f;border:1px solid #1c1c1c;border-radius:8px;overflow:hidden;text-decoration:none;display:block}' +
    '#newsStrip .nc:hover{border-color:#2a3546}' +
    '#newsStrip .nt{height:64px;background:#141414 center/cover no-repeat;display:flex;align-items:center;justify-content:center;font-size:9px;color:#4b5869}' +
    '#newsStrip .nb{padding:8px 9px}' +
    '#newsStrip .nl{font-size:11px;line-height:1.35;color:#dfe7f1;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}' +
    '#newsStrip .nm{font-size:9px;color:#5b6879;margin-top:5px;display:flex;justify-content:space-between}' +
    '#newsStrip .nm b{color:#7d8b9e;font-weight:500}' +
    '@media(max-width:900px){#newsStrip .ng{grid-template-columns:1fr 1fr}}';
  document.head.appendChild(st);

  var box = document.createElement('div');
  box.id = 'newsStrip';
  box.innerHTML = '<div class="nh"><span>MARKET NEWS</span><i>live</i></div><div class="ng" id="ngrid"></div>';

  function mount(){
    var app = document.querySelector('.app');
    var ft = document.querySelector('.ft');
    if (!app) return false;
    if (ft) app.insertBefore(box, ft); else app.appendChild(box);
    return true;
  }

  function ago(ms){
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 60) return m + 'm';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h';
    return Math.floor(h / 24) + 'd';
  }

  var KW = /gold|xau|fed|fomc|dollar|inflation|rate cut|treasury|cpi|payroll|silver|oil|iran|usd|central bank/i;

  function load(){
    fetch('/api/news2').then(function(r){ return r.json(); }).then(function(d){
      var g = document.getElementById('ngrid');
      if (!g) return;
      var all = d.items || [];
      var pick = all.filter(function(x){ return KW.test(x.t || ''); });
      if (pick.length < 4) pick = all;
      if (!pick.length){
        g.innerHTML = '<div style="font-size:11px;color:#5b6879">' + (d.note || 'no news') + '</div>';
        return;
      }
      g.innerHTML = pick.slice(0, 8).map(function(x){
        var img = x.img ? ' style="background-image:url(' + x.img + ')"' : '';
        return '<a class="nc" href="' + (x.url || '#') + '" target="_blank" rel="noopener">' +
          '<div class="nt"' + img + '>' + (x.img ? '' : 'NEWS') + '</div>' +
          '<div class="nb"><div class="nl">' + (x.t || '') + '</div>' +
          '<div class="nm"><b>' + (x.src || '') + '</b><span>' + ago(x.at) + '</span></div></div></a>';
      }).join('');
    }).catch(function(){});
  }

  if (mount()){ load(); setInterval(load, 300000); }
  else { setTimeout(function(){ if (mount()){ load(); setInterval(load, 300000); } }, 800); }
})();
