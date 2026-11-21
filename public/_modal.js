<script>
(function(){
  var c=document.getElementById('kwp'); if(!c) return;
  var x=c.getContext('2d'),W,H,seed=31;
  function rnd(){ seed=(seed*1103515245+12345)&0x7fffffff; return seed/0x7fffffff; }
  function fit(){ var r=c.getBoundingClientRect(); W=c.width=r.width*devicePixelRatio; H=c.height=r.height*devicePixelRatio; }
  fit(); window.addEventListener('resize',fit);
  var n=22,bars=[],off=0,p=0.5;
  for(var i=0;i<n;i++){ var o=p,vol=0.05+rnd()*0.09,cl=o+(rnd()-0.5)*vol;
    bars.push({o:o,c:cl,h:Math.max(o,cl)+rnd()*vol*0.4,l:Math.min(o,cl)-rnd()*vol*0.4}); p=cl; }
  var dots=[]; for(var j=0;j<26;j++) dots.push({x:rnd(),y:rnd(),r:0.6+rnd()*1.6,s:0.0003+rnd()*0.0009});
  var t=0;
  function draw(){
    x.clearRect(0,0,W,H);
    var dpr=devicePixelRatio;
    x.strokeStyle='rgba(30,39,51,.5)'; x.lineWidth=1*dpr;
    for(var gx=0;gx<W;gx+=34*dpr){ x.beginPath(); x.moveTo(gx,0); x.lineTo(gx,H); x.stroke(); }
    for(var gy=0;gy<H;gy+=34*dpr){ x.beginPath(); x.moveTo(0,gy); x.lineTo(W,gy); x.stroke(); }
    var step=W/n,bw=Math.max(2,step*0.5);
    for(var i2=0;i2<n;i2++){
      var b=bars[i2],idx=(i2+off)%n,bx=idx*step,up=b.c>=b.o;
      x.strokeStyle=up?'rgba(61,220,132,.42)':'rgba(239,95,109,.42)';
      x.fillStyle=up?'rgba(61,220,132,.42)':'rgba(239,95,109,.42)';
      x.lineWidth=1*dpr;
      x.beginPath(); x.moveTo(bx+step/2,H*(1-b.h)); x.lineTo(bx+step/2,H*(1-b.l)); x.stroke();
      var top=Math.min(H*(1-b.o),H*(1-b.c)),hgt=Math.max(1,Math.abs(H*(1-b.c)-H*(1-b.o)));
      x.fillRect(bx+(step-bw)/2,top,bw,hgt);
    }
    off=(off+0.035)%n;
    x.beginPath(); x.strokeStyle='rgba(232,182,76,.35)'; x.lineWidth=1.2*dpr;
    for(var px=0;px<=W;px+=6*dpr){
      var yy=H*0.55+Math.sin((px/W)*6+t)*H*0.10+Math.sin((px/W)*13+t*1.7)*H*0.04;
      if(px===0) x.moveTo(px,yy); else x.lineTo(px,yy);
    }
    x.stroke(); t+=0.012;
    for(var k=0;k<dots.length;k++){
      var d=dots[k]; d.y-=d.s; if(d.y<-0.05){ d.y=1.05; d.x=rnd(); }
      x.beginPath();
      x.fillStyle=k%3===0?'rgba(61,220,132,.45)':'rgba(232,182,76,.35)';
      x.arc(d.x*W,d.y*H,d.r*dpr,0,Math.PI*2); x.fill();
    }
    requestAnimationFrame(draw);
  }
  draw();
  var em=document.getElementById('kemail'),rq=document.getElementById('kreq'),er=document.getElementById('kerr');
  if(rq&&em){ rq.onclick=function(){
    var v=(em.value||'').trim();
    if(!v||v.indexOf('@')<0){ er.style.color='#ef5f6d'; er.textContent='Enter a valid email'; return; }
    rq.disabled=true; rq.textContent='sending...';
    fetch('/api/request-key',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:v})})
      .then(function(r){return r.json();})
      .then(function(d){
        if(d&&d.ok){ er.style.color='#3ddc84'; er.textContent='Request sent. Admin will contact you.'; rq.textContent='Sent'; }
        else { er.style.color='#ef5f6d'; er.textContent='Failed, try again'; rq.disabled=false; rq.textContent='Request key'; }
      })
      .catch(function(){ er.style.color='#ef5f6d'; er.textContent='Network error'; rq.disabled=false; rq.textContent='Request key'; });
  };}
})();
</script>
