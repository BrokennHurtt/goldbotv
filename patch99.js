const fs=require('fs');
const P='public/index.html';
let h=fs.readFileSync(P,'utf8');
const OLD="$('rr').textContent=(s.rr_tp1!=null)?'1:'+s.rr_tp1:'-';";
const NEW="var _e=s.entry||{};var _m=(Number(_e.low)+Number(_e.high))/2;var _k=Math.abs(_m-Number(s.stop_loss));var _w=Math.abs(Number(s.tp1)-_m);$('rr').textContent=(_k>0&&_w>0)?'1:'+(_w/_k).toFixed(2):'-';";
if(h.indexOf(OLD)>-1){ h=h.split(OLD).join(NEW); console.log('OK rr'); } else console.log('MISS rr');
fs.writeFileSync(P,h,'utf8');