(function(){
  var st = document.createElement('style');
  st.textContent =
    '#nl3{border:1px solid #3a1a1f;border-radius:10px;padding:10px 11px;background:linear-gradient(180deg,#120a0c,#080506);margin:8px 0 10px}' +
    '#nl3 .bh{display:flex;align-items:center;gap:6px;font-size:8.5px;letter-spacing:.14em;color:#ef5f6d;font-weight:800;margin-bottom:6px}' +
    '#nl3 .dot{width:5px;height:5px;border-radius:50%;background:#ef5f6d;box-shadow:0 0 7px #ef5f6d}' +
    '#nl3 .cnt{margin-left:auto;color:#7d8b9e;font-weight:600}' +
    '#nl3 .ev{display:flex;align-items:center;gap:9px;padding:6px 0;border-top:1px solid #241316}' +
    '#nl3 .ev:first-of-type{border-top:0}' +
    '#nl3 .et{flex:1;min-width:0}' +
    '#nl3 .et b{display:block;font-size:10.5px;color:#f3e3e5;line-height:1.3}' +
    '#nl3 .et span{font-size:8px;color:#7d8b9e}' +
    '#nl3 .tm{font-size:8.5px;font-family:ui-monospace,Menlo,monospace;color:#e8b64c;font-weight:700;white-space:nowrap}' +
    '#nl2{display:flex;flex-direction:column;margin-top:8px}' +
    '#nl2 a{display:flex;gap:9px;padding:8px 0;border-bottom:1px solid #161616;text-decoration:none;align-items:flex-start}' +
    '#nl2 a:last-child{border-bottom:0}' +
    '#nl2 .th{width:40px;height:40px;border-radius:5px;background:#141414 center/contain no-repeat;flex:0 0 40px;border:1px solid #1c1c1c}' +
    '#nl2 .tx{flex:1;min-width:0}' +
    '#nl2 .hl{font-size:10.5px;line-height:1.35;color:#dfe7f1;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}' +
    '#nl2 .mt{display:flex;align-items:center;gap:6px;margin-top:4px}' +
    '#nl2 .imp{font-size:7.5px;font-weight:800;padding:1px 5px;border-radius:3px;letter-spacing:.05em}' +
    '#nl2 .hi{background:#3a1a1f;color:#ef5f6d}' +
    '#nl2 .md{background:#3a2c12;color:#e8b64c}' +
    '#nl2 .lo{background:#1a2430;color:#7d8b9e}' +
    '#nl2 .src{font-size:8.5px;color:#7d8b9e}' +
    '#nl2 .ago{margin-left:auto;font-size:8.5px;color:#5b6879;font-family:ui-monospace,Menlo,monospace}' +
    '#nl2 .soon{color:#e8b64c;font-weight:700}';
  document.head.appendChild(st);

  var KW = /gold|xau|fed|fomc|dollar|inflation|rate cut|treasury|cpi|payroll|silver|oil|iran|usd|central bank/i;

  function impact(t){
    var s = (t || '').toLowerCase();
    if (/fed|fomc|rate decision|rate cut|rate hike|cpi|ppi|pce|gdp|inflation|payroll|nfp|nonfarm|jobless|unemployment|retail sales|ism|pmi|recession|war|strike|sanction|tariff|invasion/.test(s)) return ['HI','hi'];
    if (/dollar|treasury|yield|oil|gold|xau|silver|central bank|jobs|unemployment/.test(s)) return ['MD','md'];
    return ['LO','lo'];
  }

  function clockStr(ms){
    var d = new Date(ms);
    return ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2);
  }

  function ago(ms){
    var m = Math.round((ms - Date.now()) / 60000);
    if (m > 1) return m < 60 ? ('in ' + m + 'm') : ('in ' + Math.floor(m / 60) + 'h');
    return clockStr(ms);
  }

  function build(){
    var host = document.querySelector('.news');
    if (!host) return false;
    if (document.getElementById('nl2')) return true;
    var a = document.getElementById('nst'); if (a) a.style.display = 'none';
    var b = document.getElementById('nlist'); if (b) b.style.display = 'none';
    var cal = document.createElement('div');
    cal.id = 'nl3';
    cal.style.display = 'none';
    host.appendChild(cal);
    var box = document.createElement('div');
    box.id = 'nl2';
    host.appendChild(box);
    return true;
  }

  function loadCal(){
    fetch('/api/cal').then(function(r){ return r.json(); }).then(function(d){
      var box = document.getElementById('nl3');
      if (!box) return;
      var items = (d.items || []).slice(0, 6);
      if (!items.length) { box.style.display = 'none'; return; }
      box.style.display = 'block';
      box.innerHTML = '<div class="bh"><span class="dot"></span>HIGH IMPACT · USD<span class="cnt">' + items.length + ' events</span></div>' +
        items.map(function(e){
          var m = Math.round((e.at - Date.now()) / 60000);
          var t = m <= 0 ? (Math.abs(m) + 'm ago') : (m < 60 ? ('in ' + m + 'm') : ('in ' + Math.floor(m / 60) + 'h'));
          return '<div class="ev"><div class="et"><b>' + e.title + '</b><span>' +
            (e.forecast ? 'fc ' + e.forecast + ' · ' : '') + clockStr(e.at) + ' UTC</span></div>' +
            '<span class="tm">' + t + '</span></div>';
        }).join('');
    }).catch(function(){});
  }

  function load(){
    loadCal();
    fetch('/api/news2').then(function(r){ return r.json(); }).then(function(d){
      var box = document.getElementById('nl2');
      if (!box) return;
      var all = d.items || [];
      var pick = all.filter(function(x){ return KW.test(x.t || ''); });
      if (pick.length < 4) pick = all;
      if (!pick.length){
        box.innerHTML = '<div style="font-size:10.5px;color:#5b6879">' + (d.note || 'no news') + '</div>';
        return;
      }
      box.innerHTML = pick.slice(0, 6).map(function(x){
        var img = x.img ? ' style="background-image:url(' + x.img + ')"' : '';
        var im = impact(x.t);
        var ag = ago(x.at);
        var cls = ag.indexOf('in ') === 0 ? 'ago soon' : 'ago';
        return '<a href="' + (x.url || '#') + '" target="_blank" rel="noopener">' +
          '<div class="th"' + img + '></div>' +
          '<div class="tx"><div class="hl">' + (x.t || '') + '</div>' +
          '<div class="mt"><span class="imp ' + im[1] + '">' + im[0] + '</span>' +
          '<span class="src">' + (x.src || '') + '</span>' +
          '<span class="' + cls + '">' + ag + '</span></div></div></a>';
      }).join('');
    }).catch(function(){});
  }

  function start(){ if (build()){ load(); setInterval(load, 300000); } else { setTimeout(start, 700); } }
  start();
})();
