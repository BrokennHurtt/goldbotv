(function(){
  function nextOpen(now){
    var t = new Date(now);
    t.setUTCHours(22,0,0,0);
    var add = (7 - t.getUTCDay()) % 7;
    if (add === 0 && now.getUTCHours() >= 22) add = 7;
    t.setUTCDate(t.getUTCDate() + add);
    return t;
  }
  function tick(){
    var el = document.getElementById('mkt');
    if (!el) return;
    var now = new Date();
    var d = now.getUTCDay();
    var h = now.getUTCHours() + now.getUTCMinutes() / 60;
    var closed = (d === 6) || (d === 5 && h >= 21) || (d === 0 && h < 22);
    if (closed){
      var t = nextOpen(now);
      var ms = t - now;
      var hh = Math.floor(ms / 3600000);
      var mm = Math.floor((ms % 3600000) / 60000);
      el.className = 'mktchip on';
      el.innerHTML = '<i></i><b>Market closed</b> · opens in ' + hh + 'h ' + mm + 'm';
    } else {
      var c = new Date(now);
      c.setUTCHours(21,0,0,0);
      var ms2 = c - now;
      if (ms2 < 0){ c.setUTCDate(c.getUTCDate() + 1); ms2 = c - now; }
      var h2 = Math.floor(ms2 / 3600000);
      var m2 = Math.floor((ms2 % 3600000) / 60000);
      el.className = 'mktchip on ok';
      el.innerHTML = '<i></i>Market open · closes in ' + h2 + 'h ' + m2 + 'm';
    }
  }
  setInterval(tick, 60000);
  tick();
})();
