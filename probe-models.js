const fs=require('fs');
try{
  for(const l of fs.readFileSync('.env','utf8').split(/\r?\n/)){
    const m=l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if(m && !process.env[m[1]]) process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');
  }
}catch(e){}
const BASE=(process.env.FABLE_BASE_URL||'https://api.fableaiapi.com').replace(/\/$/,'');
const KEY=process.env.FABLE_KEY||process.env.FABLE_API_KEY;
if(!KEY){ console.log('NO KEY in .env - add FABLE_KEY'); process.exit(1); }
const MODELS=['claude-sonnet-5-5','claude-opus-5-5','claude-haiku-5-5','claude-fable-5-2'];
const SYS='You are an XAUUSD M15 analyst. Reply with ONE JSON object only.';
const C=[
'3570.10 3572.30 3568.90 3569.50 4200',
'3569.50 3570.80 3566.10 3566.80 5100',
'3566.80 3567.40 3562.20 3563.00 6300',
'3563.00 3563.90 3558.40 3559.10 7200',
'3559.10 3560.20 3555.60 3556.30 6800',
'3556.30 3557.10 3552.80 3553.60 7500',
'3553.60 3555.40 3552.10 3554.60 6100',
'3554.60 3556.00 3553.20 3554.00 4800'
].join('\n');
const USER='Symbol XAUUSD. Live price 3554.00. ATR14 6.80.\nLast 8 M15 candles O H L C V:\n'+C+'\nReturn JSON with keys: verdict, confidence, entry_low, entry_high, stop_loss, tp1, tp2, rationale.';
const NEED=['verdict','confidence','entry_low','entry_high','stop_loss','tp1','tp2','rationale'];
(async()=>{
  for(const m of MODELS){
    const t0=Date.now();
    try{
      const ctrl=new AbortController();
      const to=setTimeout(()=>ctrl.abort(),60000);
      const r=await fetch(BASE+'/v1/chat/completions',{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json','Authorization':'Bearer '+KEY},
        body:JSON.stringify({model:m,messages:[{role:'system',content:SYS},{role:'user',content:USER}],max_tokens:600,temperature:0.3})
      });
      clearTimeout(to);
      const j=await r.json();
      const txt=(j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||'';
      let ok=false,v='',f='';
      try{
        const a=txt.indexOf('{'),b=txt.lastIndexOf('}');
        const o=JSON.parse(txt.slice(a,b+1));
        ok=true; v=o.verdict||'';
        f=NEED.every(k=>o[k]!==undefined)?'all':'missing';
      }catch(e){}
      console.log(m.padEnd(19)+(ok?'JSON-OK':'JSON-BAD').padEnd(10)+String(Date.now()-t0)+'ms'.padEnd(6)+'verdict='+v+' fields='+f);
    }catch(e){ console.log(m.padEnd(19)+'ERROR '+e.message); }
  }
})();