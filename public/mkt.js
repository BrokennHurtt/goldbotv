function sesTag(){
  var n=new Date();
  var h=n.getUTCHours()+n.getUTCMinutes()/60;
  var day=n.getUTCDay();
  var s,c;
  if(day===6||(day===0&&h<22)){ return ''; }
  if(h>=12&&h<16){ s='GOOD - London+NY'; c='#1f9d63'; }
  else if(h>=7&&h<12){ s='GOOD - London'; c='#1f9d63'; }
  else if(h>=16&&h<21){ s='MID - NY pm'; c='#b98a2a'; }
  else { s='BAD - Asia'; c='#c9453f'; }
  return ' <span style="color:'+c+';border:1px solid '+c+';padding:1px 6px;border-radius:5px;font-size:11px;margin-left:6px">'+s+'</span>';
}(function(){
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
      el.innerHTML = '<i></i>Market open · closes in ' + h2 + 'h ' + m2 + 'm' + sesTag();
    }
  }
  setInterval(tick, 60000);
  tick();
})();
