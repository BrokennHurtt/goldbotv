(function(){
  var IDS = ['keyInput', 'kwp', 'kinput', 'accessKey'];
  var NAMES = ['pujix_key', 'xau_key', 'accessKey'];
  function save(v){
    if (!v) return;
    NAMES.forEach(function(n){ try { localStorage.setItem(n, v); } catch (e) {} });
  }
  function bind(){
    var inp = null;
    for (var i = 0; i < IDS.length; i++) { var e = document.getElementById(IDS[i]); if (e) { inp = e; break; } }
    if (!inp || inp.dataset.kp) return;
    inp.dataset.kp = '1';
    inp.setAttribute('autocomplete', 'off');
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('spellcheck', 'false');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'PASTE KEY';
    btn.style.cssText = 'width:100%;margin:0 0 10px;padding:11px;border-radius:10px;border:1px solid #2a3442;background:#111823;color:#e8edf4;font:600 12px/1 system-ui;letter-spacing:.08em;cursor:pointer';
    btn.onclick = function(){
      inp.focus();
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function(t){
          if (t) { inp.value = t.trim(); save(inp.value); inp.dispatchEvent(new Event('input', { bubbles: true })); }
        }).catch(function(){});
      }
    };
    inp.parentNode.insertBefore(btn, inp.nextSibling);
    inp.addEventListener('input', function(){ save(inp.value.trim()); });
    inp.addEventListener('change', function(){ save(inp.value.trim()); });
    inp.addEventListener('paste', function(e){
      var d = e.clipboardData || window.clipboardData;
      var t = d ? d.getData('text') : '';
      if (t) { e.preventDefault(); inp.value = t.trim(); save(inp.value); }
    });
  }
  setInterval(bind, 800);
})();
