function plainBox(o){try{if(!o)return'';var S=(o.signal&&typeof o.signal==='object')?o.signal:o;var v=String(S.verdict||o.signal||o.verdict||'').toUpperCase();var m=(S.macro&&typeof S.macro==='object')?S.macro:{};var st=String(m.stance||'');var e=(S.entry&&typeof S.entry==='object')?S.entry:{};function g(n){var x=Number(n);return x?x.toFixed(2):'-';}var sl=g(S.stop_loss),t1=g(S.tp1),t2=g(S.tp2),lo=g(e.low),hi=g(e.high);var t;if(v.indexOf('BUY')>-1){t='<div class="plain p-buy"><b>WHY:</b> Direction UP'+(st?' (H1 '+st+')':'')+'<br><b>WHAT TO DO:</b> wait for '+lo+' - '+hi+', then BUY. Stop '+sl+'. Targets '+t1+' / '+t2+'</div>';}else if(v.indexOf('SELL')>-1){t='<div class="plain p-sell"><b>WHY:</b> Direction DOWN'+(st?' (H1 '+st+')':'')+'<br><b>WHAT TO DO:</b> wait for '+lo+' - '+hi+', then SELL. Stop '+sl+'. Targets '+t1+' / '+t2+'</div>';}else{t='<div class="plain p-wait"><b>WHY:</b> no clear direction<br><b>WHAT TO DO:</b> wait for a cleaner setup</div>';}var H=document.getElementById('pb');var made=false;if(!H){H=document.createElement('div');H.id='pb';made=true;}H.innerHTML=t;if(made){try{var R=document.querySelector('.rr'),C=R;while(C&&C.parentElement&&C.parentElement.tagName!=='BODY'&&C.parentElement.textContent.indexOf('MACRO BIAS')<0){C=C.parentElement;}(C||document.body).appendChild(H);}catch(z){document.body.appendChild(H);}}return t;}catch(x){return'';}}function fixTp1(v,lo,hi,sl,s){if(v&&isFinite(v)&&v>0)return v;var m=(Number(lo)+Number(hi))/2;var k=Math.abs(m-Number(sl));if(!isFinite(m)||!isFinite(k)||k<=0)return v;var d=String(s.verdict||s.signal||'').toUpperCase();return d.indexOf('SELL')>-1?m-k:m+k;}function expTxt(u){if(u)window.__vu=u;var t=Number(window.__vu);if(!isFinite(t)||!t)return '-';var ms=t-Date.now();if(ms<=0)return 'expired';var s=Math.floor(ms/1000);var m=Math.floor(s/60);var ss=s%60;if(m<60)return 'in '+m+'m '+ss+'s';var h=Math.floor(m/60);return 'in '+h+'h '+(m%60)+'m';}
setInterval(function(){try{var e=document.getElementById('exp');if(e&&window.__vu)e.textContent=expTxt();}catch(x){}},1000);(function(){
  var old=document.getElementById('sess');
  if(old) old.parentNode.removeChild(old);
  function find(){
    var els=document.querySelectorAll('span,div,b');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      if(e.children.length===0 && /Market open|Market closed|closes in/.test(e.textContent)) return e;
    }
    return null;
  }
  var tries=0;
  var iv=setInterval(function(){
    var t=find();
    if(t){
      var d=document.createElement('span');
      d.id='sess';
      d.style.cssText='padding:2px 8px;border-radius:6px;font-size:12px;background:#141a22;border:1px solid #24303d;white-space:nowrap';
      t.parentElement.insertBefore(d,t);
      t.style.display='none';
      function upd(){
        var n=new Date();
        var h=n.getUTCHours()+n.getUTCMinutes()/60;
        var day=n.getUTCDay();
        var s,c;
        var closed=(day===6)||(day===0&&h<22);
        if(closed){ s='Market closed - weekend'; c='#c9453f'; }
        else if(h>=12&&h<16){ s='GOOD - London+NY'; c='#1f9d63'; }
        else if(h>=7&&h<12){ s='GOOD - London'; c='#1f9d63'; }
        else if(h>=16&&h<21){ s='MID - NY pm'; c='#b98a2a'; }
        else { s='BAD - Asia'; c='#c9453f'; }
        d.style.color=c;
        d.style.borderColor=c;
        d.textContent=s;
      }
      upd();
      setInterval(upd,60000);
      clearInterval(iv);
    }
    if(++tries>60) clearInterval(iv);
  },1000);
})();