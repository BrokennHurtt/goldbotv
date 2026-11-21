(function(){
  var st = document.createElement('style');
  st.textContent =
    '#nl2{display:flex;flex-direction:column;margin-top:8px}' +
    '#nl2 a{display:flex;gap:9px;padding:8px 0;border-bottom:1px solid #161616;text-decoration:none}' +
    '#nl2 a:last-child{border-bottom:0}' +
    '#nl2 .th{width:44px;height:44px;border-radius:5px;background:#141414 center/cover no-repeat;flex:0 0 44px}' +
    '#nl2 .tx{flex:1;min-width:0}' +
    '#nl2 .hl{font-size:10.5px;line-height:1.35;color:#dfe7f1;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}' +
    '#nl2 .mt{font-size:8.5px;color:#5b6879;margin-top:4px;display:flex;justify-content:space-between}' +
    '#nl2 .mt b{color:#7d8b9e;font-weight:500}';
  document.head.appendChild(st);

  var KW = /gold|xau|fed|fomc|dollar|inflation|rate cut|treasury|cpi|payroll|silver|oil|iran|usd|central bank/i;

  function ago(ms){
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 60) return m + 'm';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h';
    return Math.floor(h / 24) + 'd';
  }

  function build(){
    var host = document.querySelector('.news');
    if (!host) return false;
    if (document.getElementById('nl2')) return true;

    var a = document.getElementById('nst'); if (a) a.style.display = 'none';
    var b = document.getElementById('nlist'); if (b) b.style.display = 'none';

    var box = document.createElement('div');
    box.id = 'nl2';
    host.appendChild(box);
    return true;
  }

  function load(){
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
        return '<a href="' + (x.url || '#') + '" target="_blank" rel="noopener">' +
          '<div class="th"' + img + '></div>' +
          '<div class="tx"><div class="hl">' + (x.t || '') + '</div>' +
          '<div class="mt"><b>' + (x.src || '') + '</b><span>' + ago(x.at) + '</span></div></div></a>';
      }).join('');
    }).catch(function(){});
  }

  function start(){ if (build()){ load(); setInterval(load, 300000); } else { setTimeout(start, 700); } }
  start();
})();
