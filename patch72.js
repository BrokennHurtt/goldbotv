const fs=require('fs');
const P='lib/analyze.js';
let a=fs.readFileSync(P,'utf8');
fs.copyFileSync(P,'lib/analyze.js.before72');
const LONG='- If macro stance is bullish or bearish you may NOT return WAIT unless the last 3 M15 candles all sit inside one small range. In that case pick the stance direction and put the limit at the range edge.';
const MID='- If price is mid-range with no level near, still give a limit entry at the range edge in the stance direction, do not wait.';
let done=false;
const out=a.split('\n').filter(ln=>{
 if(ln.trim().startsWith('- If macro stance is bullish or bearish')){
   if(done) return false;
   done=true; return true;
 }
 return true;
}).map(ln=>{
 if(ln.trim().startsWith('- If macro stance is bullish or bearish')){
   return LONG+'\n'+MID;
 }
 return ln;
}).join('\n');
fs.writeFileSync(P,out,'utf8');
const n=(out.match(/- If macro stance is bullish or bearish/g)||[]).length;
console.log('macroLines='+n+' midLine='+(out.indexOf(MID)>-1));