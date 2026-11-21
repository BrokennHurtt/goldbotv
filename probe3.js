const fs=require('fs');
const env={};
for(const l of fs.readFileSync('.env','utf8').split(/\r?\n/)){
  const m=l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if(m) env[m[1]]=m[2].trim().replace(/^["']|["']$/g,'');
}
const KEY=env.FABLE_KEY||env.ANTHROPIC_AUTH_TOKEN||'';
const BASE=(env.FABLE_BASE_URL||env.ANTHROPIC_BASE_URL||'').replace(/\/+$/,'');
(async()=>{
  const r=await fetch(BASE+'/v1/messages',{
    method:'POST',
    headers:{'content-type':'application/json','x-api-key':KEY,'anthropic-version':'2023-06-01'},
    body:JSON.stringify({model:'claude-fable-5-2',max_tokens:32,
      messages:[{role:'user',content:'Reply with exactly: OK'}]})
  });
  console.log('STATUS', r.status);
  console.log('HEADERS:');
  for(const [k,v] of r.headers) console.log('  '+k+': '+v);
  const t=await r.text();
  console.log('BODY:');
  console.log(t);
})();
