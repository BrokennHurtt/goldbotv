'use strict';
const SMC = require('./smc');
const AIConfluence = require('./ai-confluence');
/* analyze.js v2 - WAIT with pending limit plan */

const { getCandles } = require('./market');
const ind = require('./ind');

const KEY = (process.env.FABLE_KEY || '').trim();
const BASE = (process.env.FABLE_BASE_URL || 'https://api.fableaiapi.com').replace(/\/+$/, '');
const MODEL = 'claude-fable-5-2';

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v)));
const r = (v, d) => Number(Number(v).toFixed(d));
const last = (arr) => {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] != null && isFinite(arr[i])) return arr[i];
  }
  return null;
};

/* ============================== PROMPT ============================== */

const SYS = `You are an XAUUSD (spot gold) intraday desk. You receive H1, M15 and H4 data: indicators, numeric swing levels, FVG zones, BPR and Order Block zones, the last BOS, and the last 60 candles of each.

STEP 1 - H1 MACRO
Label H1 structure: HH/HL (bullish), LH/LL (bearish), or range. Name the last BOS or CHoCH. State one stance: bullish, bearish or neutral.

STEP 2 - M15 TRIGGER
Name the nearest M15 swing high and swing low from the NUMERIC LEVELS given. State whether price is at a tradeable level (swing, FVG, BPR, Order Block) or mid-range.

STEP 3 - DECISION
- H1 and M15 align and price is at a named level: BUY or SELL.
- H1 neutral: follow M15 structure.
- H1 and M15 conflict: follow H1 bias, tighten the limit, say so in rationale.
- Price mid-range with no named level nearby: WAIT with a pending limit plan at the nearest level in the H1 bias direction.
- Truly unreadable chop: WAIT with pending null.

ENTRY (BUY or SELL only)
- entry.low and entry.high define a zone. Width 0.35 to 0.6 x ATR14.
- The zone must sit within 0.6 x ATR14 of the live price.
- type is "market" when the live price is already inside the zone. If the live price is NOT inside the zone, do not use BUY or SELL - use WAIT with a pending plan instead.

STOP LOSS
- SELL: above the named M15 swing high. BUY: below the named M15 swing low.
- Distance from the entry midpoint must be between 0.5 and 1.5 x ATR14.

TAKE PROFIT
- risk = absolute difference between entry midpoint and stop_loss.
- tp1 = entry midpoint plus 1.0 x risk. This is the minimum.
- tp2 = entry midpoint plus 2.0 x risk, or the next H1 level if closer.

CONFIDENCE
- 80-95: H1 and M15 aligned, clean structure, price at a named level.
- 65-79: aligned but structure is messy.
- 50-64: counter-trend scalp only.
- WAIT with a pending plan: 40-70. WAIT with pending null: 0-39.
- Never output above 95.

WAIT OUTPUT - two forms

Form 1: WAIT with a pending limit plan. THIS IS THE DEFAULT WHEN A LEVEL EXISTS.
You MUST fill the pending object. Do NOT describe the plan in rationale - rationale only explains why you are waiting.

Hard geometry - the code will DELETE your pending if you break any of these:
- side BUY_LIMIT: BOTH entry_low and entry_high must be BELOW the live price.
- side SELL_LIMIT: BOTH entry_low and entry_high must be ABOVE the live price.
- BUY_LIMIT: stop_loss BELOW entry_low. tp1 ABOVE entry_high. tp2 ABOVE tp1.
- SELL_LIMIT: stop_loss ABOVE entry_high. tp1 BELOW entry_low. tp2 BELOW tp1.
- The entry zone must be within 2.5 x ATR14 of the live price.
- tp1 must be at least 1.0R from the entry midpoint.
- The entry must sit at a named level: swing, FVG edge, BPR, or Order Block.

Worked example. Live price 3449.23, bearish H1, waiting for a pullback to sell:
{"verdict":"WAIT","confidence":60,"macro":{"stance":"bearish","text":"H1 LH/LL, last BOS down at 3512.35."},"entry":{"low":0,"high":0,"type":"limit"},"stop_loss":0,"tp1":0,"tp2":0,"pending":{"side":"SELL_LIMIT","entry_low":3454.1,"entry_high":3455.8,"stop_loss":3461.2,"tp1":3444.0,"tp2":3437.0,"trigger":"M15 rejection wick at 3454-3456","valid_minutes":90},"rationale":"Price below the H1 BOS with bearish FVGs overhead. Waiting for a retest of the M15 swing high to sell the pullback.","invalidation":"M15 close above 3461.2","valid_minutes":90}

Form 2: WAIT with no plan. "pending": null.
- Use ONLY for unreadable chop or imminent high impact news.
- Then entry.low, entry.high, stop_loss, tp1, tp2 must all be 0.

TEXT LIMITS
- macro.text: 30 words maximum.
- rationale: 45 words maximum. Explain WHY you wait. Never put prices or a plan here.
- invalidation: 15 words maximum, naming one price and the candle behaviour that kills the setup.
- trigger: ONE short sentence describing what price must do BEFORE the limit can fill, for example "wait for a rally into the entry zone then a rejection wick". This is NOT the invalidation and must never repeat it.

RULES
- Every price you cite MUST appear in the data above. Never invent, round or shift a level.
- Plain numbers with the given decimals. No commas, no currency symbols.
- valid_minutes: 30 to 180.
- Reply with ONE JSON object and nothing else. No markdown fences, no prose.
- Use plain ASCII quotes and never start a new line inside a string value.

JSON shape:
{"verdict":"BUY|SELL|WAIT","confidence":0-100,"macro":{"stance":"bullish|bearish|neutral","text":"max 30 words"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"tp2":0,"pending":null,"rationale":"max 45 words","invalidation":"max 15 words","valid_minutes":60}

Replace "pending":null with the pending object whenever you are waiting at a level.`;

const SYS_SCAN = SYS.replace(
  'JSON shape:',
  'Add "engines_agree": true only when H1 stance and M15 direction point the same way, otherwise false.\nAdd "rr_tp1" and "rr_tp2" as the distance from entry midpoint to each target divided by risk, 2 decimals.\n\nJSON shape:'
);

/* ============================== HELPERS ============================== */

function splitDataUrl(s) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(String(s));
  if (!m) return { mediaType: 'image/png', data: String(s) };
  return { mediaType: m[1], data: m[2] };
}

async function livePrice() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch('http://127.0.0.1:5001/price', { signal: ctrl.signal });
    const j = await res.json();
    const v = Number(j.price);
    return isFinite(v) && v > 0 ? v : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function metrics(candles) {
  const closes = candles.map((c) => c.c);
  const m = ind.macd(closes);
  return {
    ema20: r(last(ind.ema(closes, 20)) || 0, 2),
    ema50: r(last(ind.ema(closes, 50)) || 0, 2),
    rsi: r(last(ind.rsi(closes, 14)) || 0, 1),
    macd: r(last(m.line) || 0, 2),
    signal: r(last(m.signal) || 0, 2),
    hist: r(last(m.hist) || 0, 2),
    adx: r(last(ind.adx(candles, 14)) || 0, 1),
    atr: r(last(ind.atr(candles, 14)) || 0, 2)
  };
}

function block(label, candles, a) {
  const tail = candles.slice(-60).map((c) =>
    new Date((c.t > 1e12 ? c.t : c.t * 1000)).toISOString().slice(5, 16).replace('T', ' ') +
    ' O' + c.o + ' H' + c.h + ' L' + c.l + ' C' + c.c + ' V' + (c.v || 0)
  ).join('\n');
  return label + '\n' +
    'RSI14 ' + a.rsi +
    ' | MACD ' + a.macd + ' (sig ' + a.signal + ', hist ' + a.hist + ')' +
    ' | ADX14 ' + a.adx + ' | ATR14 ' + a.atr + '\n' +
    'Last 60 candles (oldest to newest):\n' + tail;
}

function swings(candles, strength, keep) {
  const highs = [], lows = [];
  for (let i = strength; i < candles.length - strength; i++) {
    let isH = true, isL = true;
    for (let j = 1; j <= strength; j++) {
      if (candles[i].h < candles[i - j].h || candles[i].h < candles[i + j].h) isH = false;
      if (candles[i].l > candles[i - j].l || candles[i].l > candles[i + j].l) isL = false;
    }
    if (isH) highs.push(candles[i].h);
    if (isL) lows.push(candles[i].l);
  }
  return { highs: highs.slice(-keep), lows: lows.slice(-keep) };
}

function fvgs(candles, keep) {
  const out = [];
  for (let i = 2; i < candles.length; i++) {
    const a = candles[i - 2], c = candles[i];
    if (a.h < c.l) out.push({ type: 'bull', low: a.h, high: c.l });
    else if (a.l > c.h) out.push({ type: 'bear', low: c.h, high: a.l });
  }
  return out.slice(-keep);
}

function structureBlock(label, candles, dec) {
  const sw = swings(candles, 2, 4);
  const f = fvgs(candles, 3);
  const lc = candles[candles.length - 1];
  let bos = 'none';
  if (sw.highs.length && lc.c > sw.highs[sw.highs.length - 1]) bos = 'up @ ' + r(sw.highs[sw.highs.length - 1], dec);
  else if (sw.lows.length && lc.c < sw.lows[sw.lows.length - 1]) bos = 'down @ ' + r(sw.lows[sw.lows.length - 1], dec);

  const fAll = fvgs(candles, 20);
  const bpr = SMC.bprs(fAll);
  const obB = SMC.findOB(candles, 'BUY', lc.c);
  const obS = SMC.findOB(candles, 'SELL', lc.c);

  return label + '\n' +
    'swing_highs: ' + (sw.highs.length ? sw.highs.map((p) => r(p, dec)).join(', ') : 'none') + '\n' +
    'swing_lows: ' + (sw.lows.length ? sw.lows.map((p) => r(p, dec)).join(', ') : 'none') + '\n' +
    'FVG: ' + (f.length ? f.map((z) => z.type + ' ' + r(z.low, dec) + '-' + r(z.high, dec)).join(' | ') : 'none') + '\n' +
    'BPR: ' + (bpr.length ? bpr.slice(-3).map((z) => r(z.low, dec) + '-' + r(z.high, dec)).join(' | ') : 'none') + '\n' +
    'OB_buy: ' + (obB ? r(obB.low, dec) + '-' + r(obB.high, dec) : 'none') + '\n' +
    'OB_sell: ' + (obS ? r(obS.low, dec) + '-' + r(obS.high, dec) : 'none') + '\n' +
    'last_BOS: ' + bos;
}

/* ============================== PARSING ============================== */

function repair(s) {
  let t = String(s).replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  t = t.replace(/,\s*([}\]])/g, '$1');
  t = t.replace(/[\r\n]+/g, ' ');
  t = t.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  return t;
}

function fixQuotes(s) {
  let out = '', inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { out += ch + (s[i + 1] || ''); i++; continue; }
    if (ch !== '"') { out += ch; continue; }
    if (!inStr) { inStr = true; out += ch; continue; }
    let j = i + 1;
    while (j < s.length && /\s/.test(s[j])) j++;
    const nxt = s[j];
    if (nxt === undefined || nxt === ',' || nxt === '}' || nxt === ']' || nxt === ':') { inStr = false; out += ch; }
    else out += '\\"';
  }
  return out;
}

function parseSignal(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw.verdict ? raw : null;
  }
  const t = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const tries = [t, repair(t), fixQuotes(repair(t))];
  for (let i = 0; i < tries.length; i++) {
    try {
      const o = JSON.parse(tries[i]);
      if (o && typeof o === 'object' && o.verdict) return o;
    } catch (e) {}
  }
  return null;
}

function repairJson(t) {
  const s = String(t || '');
  const a = s.indexOf('{');
  if (a < 0) return null;
  let out = '', depth = 0, inStr = false, esc = false;
  for (let i = a; i < s.length; i++) {
    const c = s[i];
    out += c;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) break; }
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, '').replace(/"[^"]*"\s*:\s*$/, '').replace(/,\s*$/, '');
  while (depth-- > 0) out += '}';
  try {
    const o = JSON.parse(out);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch (e) { return null; }
}

function salvage(t) {
  const s = String(t || '');
  const g = (re) => { const m = s.match(re); return m ? m[1] : null; };
  const nm = (re) => { const v = g(re); return v === null ? null : Number(v); };
  const v = g(/"verdict"\s*:\s*"([A-Za-z]+)"/);
  if (!v) return null;
  const c = nm(/"confidence"\s*:\s*(\d+)/);
  return {
    verdict: String(v).toUpperCase(),
    confidence: c == null ? 50 : c,
    macro: {
      stance: g(/"stance"\s*:\s*"([a-z]+)"/) || 'neutral',
      text: g(/"text"\s*:\s*"([^"]{0,300})/) || ''
    },
    entry: {
      low: nm(/"low"\s*:\s*(-?[\d.]+)/) || 0,
      high: nm(/"high"\s*:\s*(-?[\d.]+)/) || 0,
      type: 'limit'
    },
    stop_loss: nm(/"stop_loss"\s*:\s*(-?[\d.]+)/) || 0,
    tp1: nm(/"tp1"\s*:\s*(-?[\d.]+)/) || 0,
    tp2: nm(/"tp2"\s*:\s*(-?[\d.]+)/) || 0,
    pending: null,
    rationale: g(/"rationale"\s*:\s*"([^"]{0,400})/) || '',
    invalidation: g(/"invalidation"\s*:\s*"([^"]{0,200})/) || '',
    valid_minutes: 60
  };
}

function pickJson(t) {
  if (!t) return null;
  const s = String(t);
  for (let a = 0; a < s.length; a++) {
    if (s[a] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = a; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            const o = JSON.parse(s.slice(a, j + 1));
            if (o && typeof o === 'object' && !Array.isArray(o)) return o;
          } catch (e) {}
          break;
        }
      }
    }
  }
  return repairJson(t) || salvage(t);
}

/* ============================== VALIDATION ============================== */

function validatePending(p, price, atr, dec) {
  if (!p || typeof p !== 'object') return null;

  const side = String(p.side || '').toUpperCase();
  if (!['BUY_LIMIT','SELL_LIMIT'].includes(side)) return null;

  const positive = x =>
    x != null && String(x).trim() !== '' &&
    Number.isFinite(Number(x)) && Number(x) > 0;

  if (![price,atr,p.entry_low,p.entry_high,
        p.stop_loss,p.tp1].every(positive)) return null;

  const lo = r(Number(p.entry_low),dec);
  const hi = r(Number(p.entry_high),dec);
  const sl = r(Number(p.stop_loss),dec);

  if (lo <= 0 || hi < lo || sl <= 0) return null;

  const mid = (lo+hi)/2;
  const bull = side === 'BUY_LIMIT';
  const dir = bull ? 1 : -1;

  if (bull ? hi >= price : lo <= price) return null;
  if (Math.abs(price-mid) > atr*2.5) return null;
  if (bull ? sl >= lo : sl <= hi) return null;

  const risk = Math.abs(mid-sl);
  if (!(risk > 0)) return null;

  const originalTP1 = r(Number(p.tp1),dec);
  let tp1 = originalTP1;
  let tp2 = Number(p.tp2);

  if (bull ? tp1 <= hi : tp1 >= lo) {
    tp1 = mid + dir*risk;
  }

  let rr = dir*(tp1-mid)/risk;

  if (rr < 1.0) tp1 = mid + dir*risk;
  else if (rr > 1.5) tp1 = mid + dir*risk*1.25;

  tp1 = r(tp1,dec);
  rr = dir*(tp1-mid)/risk;

  if (tp1 <= 0 || (bull ? tp1 <= hi : tp1 >= lo))
    return null;

  if (rr < 1.0-1e-8) {
    const scale = Math.pow(10,dec);
    tp1 = bull
      ? Math.ceil((mid+risk)*scale)/scale
      : Math.floor((mid-risk)*scale)/scale;
  }

  rr = dir*(tp1-mid)/risk;

  if (tp1 <= 0 || rr < 1.0-1e-8 ||
      rr > 1.5+1e-8) return null;

  if (!positive(tp2) ||
      (bull ? tp2 <= tp1 : tp2 >= tp1)) {
    tp2 = tp1 + dir*risk;
  }

  const d2 = dir*(tp2-mid)/risk;

  if (d2 < rr*1.5) tp2 = tp1+dir*risk;
  else if (d2 > 3.0) tp2 = mid+dir*risk*2.5;

  tp2 = r(tp2,dec);

  if (tp2 <= 0 || (bull ? tp2 <= tp1 : tp2 >= tp1))
    return null;

  const vm = Math.round(clamp(p.valid_minutes || 90,30,180));

  return {
    side,
    entry_low:lo,
    entry_high:hi,
    stop_loss:sl,
    tp1,
    tp2,
    rr_tp1:Number(rr.toFixed(2)),
    trigger:String(p.trigger || '').slice(0,160),
    valid_minutes:vm,
    valid_until:Date.now()+vm*60000,
    tp1_adjusted:tp1 !== originalTP1
  };
}

function waitResult(sig, conf, stance, macro, price, atr, dec, vm) {
  const pending = conf >= MIN_CONF
    ? pendOr(sig.pending, price, atr, dec, vm, conf)
    : null;

  let rationale = String(sig.rationale || '').slice(0,600);
  let invalidation = String(sig.invalidation || '').slice(0,250);

  if (sig.pending && !pending) {
    rationale = 'Pending setup rejected by risk validation. No valid entry.';
    invalidation = '';
  } else if (pending && pending.tp1_adjusted) {
    rationale = 'TP1 adjusted to satisfy risk/reward rules. ' + rationale;
  }

  return {
    verdict:'WAIT',
    confidence:conf,
    macro:{stance,text:String(macro.text || '').slice(0,400)},
    entry:{low:0,high:0,type:'limit'},
    stop_loss:0,tp1:0,tp2:0,rr_tp1:0,rr_tp2:0,
    pending,
    rationale:rationale.slice(0,600),
    invalidation,
    valid_minutes:vm,
    valid_until:Date.now()+vm*60000,
    engines_agree:false
  };
}

const MIN_CONF = Number(process.env.MIN_CONF || 50);

function pendOr(p, price, atr, dec, vm, conf) {
  return validatePending(p,price,atr,dec);
}

function validate(sig, ctx) {
  sig = sig || {};

  const price = Number(ctx.price);
  const atr = Number(ctx.atr) || price*0.001;
  const dec = ctx.dec;
  const conf = Math.round(clamp(
    sig.confidence == null ? 50 : sig.confidence,0,100
  ));

  const macro = sig.macro || {};
  let stance = String(macro.stance || 'neutral').toLowerCase();

  if (!['bullish','bearish','neutral'].includes(stance))
    stance = 'neutral';

  const vm = Math.round(clamp(sig.valid_minutes || 60,30,180));
  const verdict = String(sig.verdict || '').toUpperCase();

  const wait = s => waitResult(
    s,conf,stance,macro,price,atr,dec,vm
  );

  const reject = reason => wait({
    ...sig,
    pending:null,
    rationale:reason,
    invalidation:''
  });

  if (conf < MIN_CONF)
    return reject('Confidence below minimum threshold.');

  if (!['BUY','SELL'].includes(verdict))
    return wait(sig);

  const positive = x =>
    x != null && String(x).trim() !== '' &&
    Number.isFinite(Number(x)) && Number(x)>0;

  const e = sig.entry || {};

  if (![price,atr,e.low,e.high,sig.stop_loss,sig.tp1].every(positive))
    return reject('Invalid or missing entry, SL or TP1.');

  const el = r(Number(e.low),dec);
  const eh = r(Number(e.high),dec);
  const sl = r(Number(sig.stop_loss),dec);
  const bull = verdict === 'BUY';
  const dir = bull ? 1 : -1;

  if (el<=0 || eh<el || sl<=0)
    return reject('Invalid entry geometry.');

  if (bull ? sl>=el : sl<=eh)
    return reject('SL is on the wrong side of the entry.');

  const farSide = bull ? eh<price : el>price;

  if (farSide) {
    return wait({
      ...sig,
      pending:{
        side:bull ? 'BUY_LIMIT' : 'SELL_LIMIT',
        entry_low:el,
        entry_high:eh,
        stop_loss:sl,
        tp1:sig.tp1,
        tp2:sig.tp2,
        trigger:'Wait for price to reach '+el+'-'+eh+'.',
        valid_minutes:vm
      }
    });
  }

  if (ctx.h4 && conf<62 && (
      (bull && ctx.h4.ema20<ctx.h4.ema50) ||
      (!bull && ctx.h4.ema20>ctx.h4.ema50)
  )) return wait(sig);

  if (price<el || price>eh)
    return reject('Current price is outside the executable entry zone.');

  const mid = (el+eh)/2;
  const risk = Math.abs(mid-sl);

  const minD = Math.max(atr*0.5,Math.pow(10,-dec)*10);
  const slGap = bull ? el-sl : sl-eh;

  if (slGap<minD || risk<atr*0.6 || risk>atr*2.0)
    return reject('Structural SL is outside existing risk limits.');

  if (Math.abs(mid-price)>atr*0.8)
    return reject('Entry is outside the existing distance limit.');

  const originalTP1 = r(Number(sig.tp1),dec);
  let tp1 = originalTP1;
  let tp2 = Number(sig.tp2);

  const minTP = minD*1.4;

  if (bull ? tp1-eh<minTP : el-tp1<minTP)
    tp1 = bull ? eh+minTP : el-minTP;

  let rr = dir*(tp1-mid)/risk;

  if (rr<1) tp1 = mid+dir*risk;
  else if (rr>1.5) tp1 = mid+dir*risk*1.2;

  tp1 = r(tp1,dec);

  if (dir*(tp1-mid)/risk<1-1e-8) {
    const scale = Math.pow(10,dec);
    tp1 = bull
      ? Math.ceil((mid+risk)*scale)/scale
      : Math.floor((mid-risk)*scale)/scale;
  }

  rr = dir*(tp1-mid)/risk;

  if (tp1<=0 || rr<1-1e-8 || rr>1.5+1e-8 ||
      (bull ? tp1<=eh : tp1>=el))
    return reject('TP1 cannot satisfy risk/reward rules.');

  if (!positive(tp2) || dir*(tp2-tp1)<minD*1.8)
    tp2 = tp1+dir*minD*1.8;

  if (dir*(tp2-mid)<Math.abs(tp1-mid)*1.5)
    tp2 = tp1+dir*risk;

  if (dir*(tp2-mid)>risk*3)
    tp2 = mid+dir*risk*2;

  tp2 = r(tp2,dec);

  if (tp2<=0 || dir*(tp2-tp1)<=0)
    return reject('Invalid TP2 geometry.');

  const adjusted = tp1 !== originalTP1;

  const rationale = (
    (adjusted ? 'TP1 adjusted to satisfy risk/reward rules. ' : '') +
    String(sig.rationale || '')
  ).slice(0,600);

  return {
    verdict,
    confidence:conf,
    macro:{stance,text:String(macro.text || '').slice(0,400)},
    entry:{low:el,high:eh,type:e.type==='market'?'market':'limit'},
    stop_loss:sl,
    tp1,
    tp2,
    rr_tp1:Number(rr.toFixed(2)),
    rr_tp2:Number((Math.abs(tp2-mid)/risk).toFixed(2)),
    pending:null,
    rationale,
    invalidation:String(sig.invalidation || '').slice(0,250),
    valid_minutes:vm,
    valid_until:Date.now()+vm*60000,
    tp1_adjusted:adjusted,
    engines_agree:!!(ctx.h4 && (
      (bull && ctx.h4.ema20>ctx.h4.ema50) ||
      (!bull && ctx.h4.ema20<ctx.h4.ema50)
    ))
  };
}

function fixGeometry(sig, price, atr) {
  if (!sig) return sig;

  if (sig.verdict === 'WAIT') {
    sig.entry = {low:0,high:0,type:'limit'};
    sig.entry_low = 0;
    sig.entry_high = 0;
    sig.stop_loss = 0;
    sig.sl = 0;
    sig.tp1 = 0;
    sig.tp2 = 0;
    if (!('pending' in sig)) sig.pending = null;
    return sig;
  }

  sig.entry_low = sig.entry.low;
  sig.entry_high = sig.entry.high;
  sig.sl = sig.stop_loss;

  return sig;
}

// Restore Version A validation for Website analysis. Screenshot and custom prompts use their existing validator.
const websiteValidation = (() => {
  function validatePending(p, price, atr, dec) {
    if (!p || typeof p !== 'object') return null;
    const side = String(p.side || '').toUpperCase();
    if (side !== 'BUY_LIMIT' && side !== 'SELL_LIMIT') return null;

    let lo = Number(p.entry_low), hi = Number(p.entry_high);
    if (!isFinite(lo) && !isFinite(hi)) return null;
    if (!isFinite(lo)) lo = hi;
    if (!isFinite(hi)) hi = lo;
    if (lo > hi) { const t = lo; lo = hi; hi = t; }
    const mid = (lo + hi) / 2;
    if (!(mid > 0)) return null;

    if (side === 'BUY_LIMIT' && hi >= price) return null;
    if (side === 'SELL_LIMIT' && lo <= price) return null;
    if (Math.abs(price - mid) > atr * 2.5) return null;

    const minD = Math.max(atr * 0.5, Math.pow(10, -dec) * 10);
    let sl = Number(p.stop_loss), tp1 = Number(p.tp1), tp2 = Number(p.tp2);

    if (side === 'BUY_LIMIT') {
      if (!isFinite(sl) || sl >= lo) sl = lo - minD;
      if (!isFinite(tp1) || tp1 <= hi) tp1 = mid + Math.abs(mid - sl);
      if (!isFinite(tp2) || tp2 <= tp1) tp2 = tp1 + Math.abs(mid - sl);
    } else {
      if (!isFinite(sl) || sl <= hi) sl = hi + minD;
      if (!isFinite(tp1) || tp1 >= lo) tp1 = mid - Math.abs(mid - sl);
      if (!isFinite(tp2) || tp2 >= tp1) tp2 = tp1 - Math.abs(mid - sl);
    }

    const risk = Math.abs(mid - sl);
    if (!(risk > 0)) return null;
    let rr1 = Math.abs(tp1 - mid) / risk;
    const pdir = side === 'BUY_LIMIT' ? 1 : -1;
    let d1 = Math.abs(tp1 - mid) / risk;
    if (d1 < 1.0) tp1 = mid + pdir * risk * 1.0;
    else if (d1 > 1.5) tp1 = mid + pdir * risk * 1.25;
    d1 = Math.abs(tp1 - mid) / risk;
    const d2 = Math.abs(tp2 - mid) / risk;
    if (d2 < d1 * 1.5) tp2 = tp1 + pdir * risk;
    else if (d2 > 3.0) tp2 = mid + pdir * risk * 2.5;
    rr1 = d1;

    const vm = Math.round(clamp(p.valid_minutes || 90, 30, 180));
    return {
      side: side,
      entry_low: r(lo, dec),
      entry_high: r(hi, dec),
      stop_loss: r(sl, dec),
      tp1: r(tp1, dec),
      tp2: r(tp2, dec),
      rr_tp1: Number(rr1.toFixed(2)),
      trigger: String(p.trigger || '').slice(0, 160),
      valid_minutes: vm,
      valid_until: Date.now() + vm * 60000
    };
  }

  function waitResult(sig, conf, stance, macro, price, atr, dec, vm) {
    return {
      verdict: 'WAIT',
      confidence: conf,
      macro: { stance: stance, text: String(macro.text || '').slice(0, 400) },
      entry: { low: 0, high: 0, type: 'limit' },
      stop_loss: 0, tp1: 0, tp2: 0, rr_tp1: 0, rr_tp2: 0,
      pending: pendOr(sig.pending, price, atr, dec, vm, conf),
      rationale: String(sig.rationale || '').slice(0, 600),
      invalidation: String(sig.invalidation || '').slice(0, 250),
      valid_minutes: vm,
      valid_until: Date.now() + vm * 60000,
      engines_agree: false
    };
  }

  const MIN_CONF = Number(process.env.MIN_CONF || 50);

  function pendOr(p, price, atr, dec, vm, conf) {
    const v = validatePending(p, price, atr, dec);
    if (v || !p || conf < MIN_CONF) return v;
    const side = String(p.side || '').toUpperCase();
    const pad = atr * 0.15;
    let lo = Number(p.entry_low) || 0, hi = Number(p.entry_high) || 0;
    let sl = Number(p.stop_loss) || 0, tp1 = Number(p.tp1) || 0, tp2 = Number(p.tp2) || 0;
    if (!(lo > 0) || !(hi > 0) || !(sl > 0) || !(tp1 > 0)) return v;
    if (side === 'BUY_LIMIT') {
      const s = hi >= price ? (hi - price + pad) : 0;
      lo -= s; hi -= s; sl -= s; tp1 -= s; tp2 -= s;
    } else if (side === 'SELL_LIMIT') {
      const s = lo <= price ? (price - lo + pad) : 0;
      lo += s; hi += s; sl += s; tp1 += s; tp2 += s;
    } else return v;
    return validatePending({ side: side, entry_low: lo, entry_high: hi, stop_loss: sl, tp1: tp1, tp2: tp2, trigger: p.trigger, valid_minutes: vm }, price, atr, dec);
  }

  function validate(sig, ctx) {
    const price = Number(ctx.price);
    const MIN_CONF = Number(process.env.MIN_CONF || 50);
    const atr = Number(ctx.atr) || price * 0.001;
    const dec = ctx.dec;

    let verdict = String(sig.verdict || '').toUpperCase();
    if (['BUY', 'SELL', 'WAIT'].indexOf(verdict) < 0) verdict = 'WAIT';

    const conf = Math.round(clamp(sig.confidence == null ? 50 : sig.confidence, 0, 100));

    const macro = sig.macro || {};
    let stance = String(macro.stance || 'neutral').toLowerCase();
    if (['bullish', 'bearish', 'neutral'].indexOf(stance) < 0) stance = 'neutral';
    const vm = Math.round(clamp(sig.valid_minutes || 60, 30, 180));
    if (conf < MIN_CONF) { sig.pending = null; return waitResult(sig, conf, stance, macro, price, atr, dec, vm); }

    if (verdict === 'WAIT') return waitResult(sig, conf, stance, macro, price, atr, dec, vm);

    let el = Number(sig.entry && sig.entry.low);
    let eh = Number(sig.entry && sig.entry.high);
    if (!isFinite(el) || !isFinite(eh)) { el = price - atr * 0.15; eh = price + atr * 0.15; }
    if (el > eh) { const t = el; el = eh; eh = t; }
    const mid = (el + eh) / 2;

    const minD = Math.max(atr * 0.5, Math.pow(10, -dec) * 10);
    let sl = Number(sig.stop_loss);
    let tp1 = Number(sig.tp1);
    let tp2 = Number(sig.tp2);

    if (verdict === 'SELL') {
      if (!isFinite(sl) || sl - eh < minD) sl = eh + minD;
      if (!isFinite(tp1) || el - tp1 < minD * 1.4) tp1 = el - minD * 1.4;
      if (!isFinite(tp2) || tp1 - tp2 < minD * 1.8) tp2 = tp1 - minD * 1.8;
    } else {
      if (!isFinite(sl) || el - sl < minD) sl = el - minD;
      if (!isFinite(tp1) || tp1 - eh < minD * 1.4) tp1 = eh + minD * 1.4;
      if (!isFinite(tp2) || tp2 - tp1 < minD * 1.8) tp2 = tp1 + minD * 1.8;
    }

    const risk = Math.abs(mid - sl) || atr;
    const dir = verdict === 'SELL' ? -1 : 1;

    if (dir * (tp1 - mid) < risk * 1.0) tp1 = mid + dir * risk * 1.0;
    if (dir * (tp1 - mid) > risk * 1.5) tp1 = mid + dir * risk * 1.2;
    if (dir * (tp2 - mid) < Math.abs(tp1 - mid) * 1.5) tp2 = tp1 + dir * risk;
    if (dir * (tp2 - mid) > risk * 3.0) tp2 = mid + dir * risk * 2.0;


    const farSide = (verdict === 'SELL' && el > price) || (verdict === 'BUY' && eh < price);
    if (farSide) {
      sig.pending = {
        side: verdict === 'SELL' ? 'SELL_LIMIT' : 'BUY_LIMIT',
        entry_low: el, entry_high: eh,
        stop_loss: sl, tp1: tp1, tp2: tp2,
        trigger: sig.rationale || '',
        valid_minutes: vm
      };
      return waitResult(sig, conf, stance, macro, price, atr, dec, vm);
    }

    if (ctx.h4) {
      if (verdict === 'BUY' && ctx.h4.ema20 < ctx.h4.ema50 && conf < 62) verdict = 'WAIT';
      else if (verdict === 'SELL' && ctx.h4.ema20 > ctx.h4.ema50 && conf < 62) verdict = 'WAIT';
    }

    if (verdict === 'WAIT') return waitResult(sig, conf, stance, macro, price, atr, dec, vm);

    const riskReal = Math.max(Math.abs(mid - sl), 0.0001);
    return {
      verdict: verdict,
      confidence: conf,
      macro: { stance: stance, text: String(macro.text || '').slice(0, 400) },
      entry: {
        low: r(el, dec),
        high: r(eh, dec),
        type: sig.entry && sig.entry.type === 'market' ? 'market' : 'limit'
      },
      stop_loss: r(sl, dec),
      tp1: r(tp1, dec),
      tp2: r(tp2, dec),
      rr_tp1: Number((Math.abs(tp1 - mid) / riskReal).toFixed(2)),
      rr_tp2: Number((Math.abs(tp2 - mid) / riskReal).toFixed(2)),
      pending: null,
      rationale: String(sig.rationale || '').slice(0, 600),
      invalidation: String(sig.invalidation || '').slice(0, 250),
      valid_minutes: vm,
      valid_until: Date.now() + vm * 60000,
      engines_agree: !!(ctx.h4 && (
        (verdict === 'SELL' && ctx.h4.ema20 < ctx.h4.ema50) ||
        (verdict === 'BUY' && ctx.h4.ema20 > ctx.h4.ema50)
      ))
    };
  }

  function fixGeometry(sig, price, atr) {
    if (!sig) return sig;
    if (!isFinite(atr) || atr <= 0) atr = Math.max(price * 0.001, 0.5);
    const v = String(sig.verdict || '').toUpperCase();

    if (v === 'WAIT') {
      sig.entry = { low: 0, high: 0, type: 'limit' };
      sig.entry_low = 0;
      sig.entry_high = 0;
      sig.stop_loss = 0;
      sig.sl = 0;
      sig.tp1 = 0;
      sig.tp2 = 0;
      if (!('pending' in sig)) sig.pending = null;
      return sig;
    }

    const e = sig.entry || {};
    let low = Number(e.low);
    let high = Number(e.high);
    if (!isFinite(low) && isFinite(high)) low = high;
    if (!isFinite(high) && isFinite(low)) high = low;
    if (!isFinite(low) || !isFinite(high)) { low = price - atr * 0.15; high = price + atr * 0.15; }
    if (low > high) { const t = low; low = high; high = t; }

    let mid = (low + high) / 2;
    const maxD = atr * 0.8;
    if (Math.abs(mid - price) > maxD) {
      const half = Math.min((high - low) / 2, maxD);
      const cm = Math.min(Math.max(mid, price - maxD + half), price + maxD - half);
      low = cm - half;
      high = cm + half;
      mid = cm;
    }

    let sl = Number(sig.stop_loss);
    if (!isFinite(sl) || sl <= 0) sl = v === 'SELL' ? high + atr * 0.5 : low - atr * 0.5;
    const minS = atr * 0.6, maxS = atr * 2.0;
    let d = Math.abs(sl - mid);
    if (d < minS) { sl = v === 'SELL' ? mid + minS : mid - minS; d = minS; }
    if (d > maxS) { sl = v === 'SELL' ? mid + maxS : mid - maxS; d = maxS; }

    const rk = d;
    let tp1 = Number(sig.tp1);
    let tp2 = Number(sig.tp2);
    if (!isFinite(tp1) || (v === 'SELL' ? tp1 >= mid : tp1 <= mid)) tp1 = v === 'SELL' ? mid - rk : mid + rk;
    if (!isFinite(tp2) || (v === 'SELL' ? tp2 >= tp1 : tp2 <= tp1)) tp2 = v === 'SELL' ? tp1 - rk : tp1 + rk;

    sig.entry_low = low;
    sig.entry_high = high;
    sig.entry = { low: low, high: high, type: e.type === 'market' ? 'market' : 'limit' };
    sig.stop_loss = sl;
    sig.sl = sl;
    sig.tp1 = tp1;
    sig.tp2 = tp2;
    return sig;
  }

  return { validate, fixGeometry };
})();

/* ============================== MODEL CALL ============================== */

async function post(content, model, temp, sys) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 60000);
  try {
    return await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: model,
        max_tokens: 8000,
        temperature: temp,
        thinking: { type: 'disabled' },
        system: String(sys || SYS),
        messages: [{
          role: 'user',
          content: [{
            type: 'text',
            text: 'STRICT: reply with ONLY one minified JSON object. No prose, no markdown, no code fences. Respect the word limits in the system prompt.'
          }].concat(content)
        }]
      }),
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(tid);
  }
}

const _cc = new Map();

async function getCandlesCached(sym, tf, n, ttl) {
  const k = sym + '|' + tf + '|' + n;
  const now = Date.now();
  const h = _cc.get(k);
  if (h && now - h.t < ttl) return h.v;
  const v = await getCandles(sym, tf, n);
  _cc.set(k, { t: now, v: v });
  return v;
}

async function callModel(userText, imageBase64, sys) {
  userText = 'Return ONLY one single-line minified JSON object. No prose, no markdown, no code fences.\n\n' + userText;

  const content = [];
  if (imageBase64) {
    const img = splitDataUrl(imageBase64);
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType, data: img.data }
    });
  }
  content.push({ type: 'text', text: userText });

  let res = await post(content, MODEL, 0, sys);
  if (!res.ok) {
    const t = await res.text();
    if (/model/i.test(t)) {
      res = await post(content, MODEL, 0, sys);
      if (!res.ok) throw new Error('gateway ' + res.status + ': ' + (await res.text()).slice(0, 180));
    } else {
      throw new Error('gateway ' + res.status + ': ' + t.slice(0, 180));
    }
  }

  const j = await res.json();
  const blocks = j.content || [];
  console.log('[an] stop', j.stop_reason, 'blocks', blocks.map((c) => c.type + ':' + ((c.text || c.thinking || '').length)).join(','));

  const textAll = blocks.map((c) => c.text || c.thinking || '').join('\n');
  const text = blocks.filter((c) => c.type === 'text').map((c) => c.text || '').join('\n') || textAll;
  console.log('[an] len', text.length, JSON.stringify(text.slice(0, 160)));
  if (!text) console.log('[an] raw', JSON.stringify(j).slice(0, 500));

  if (/Out of tokens/i.test(text)) throw new Error('quota: ' + text.slice(0, 150));

  const sig = parseSignal(pickJson(text));
  if (!sig) {
    console.log('[an] FAIL stop=' + j.stop_reason + ' len=' + text.length);
    throw new Error('model returned unparseable JSON (stop ' + j.stop_reason + ', ' + text.length + 'ch): ' + text.slice(0, 160));
  }

  return { sig: sig, usage: j.usage, model: j.model };
}

/* ============================== MAIN ============================== */

function confluenceBlock(label, candles, minutes) {
  try {
    const now = Date.now();
    const closed = candles.filter(c => {
      const t = c.t > 1e12 ? c.t : c.t * 1000;
      return Number.isFinite(t) && t + minutes * 60000 <= now;
    }).slice(-60);

    const atr = last(ind.atr(closed, 14));
    const data = AIConfluence.detect(closed, atr);

    return label + '\n' + JSON.stringify(data);
  } catch (e) {
    return label + '\nOptional confluence unavailable';
  }
}

async function analyze(symbol, imageBase64) {
  const opts = arguments[2] || {}; const useH4 = !!(imageBase64 || opts.sys);
  const sysPrompt = opts.sys || (imageBase64 ? SYS : SYS.replace("H1, M15 and H4 data", "H1 and M15 data").replace("Name the last BOS or CHoCH.", "Describe the current H1 structure using the strongest relevant evidence. Do not force BOS or CHoCH.") + "\n\nSMC AND ICT LIMIT ENTRY ANALYSIS:\nEvaluate H1 and M15 only using the supplied candle data. H1 determines macro bias and M15 determines entry structure. Do not infer H4 conditions.\nEvaluate BOS, CHoCH, MSS, FVG, IFVG, Order Blocks, BPR, liquidity sweeps, equal highs and lows, displacement, premium and discount, OTE, internal and external liquidity, and inducement.\nOnly report evidence supported by the supplied data.\nTreat additional concepts as optional confluence, not mandatory entry gates.\nMissing optional confluence must not by itself cause WAIT.\nDo not double count correlated structure signals.\nPrefer the nearest valid structural entry zone with acceptable risk reward.\nPreserve all existing entry geometry and risk rules.\nFor a valid pending BUY_LIMIT or SELL_LIMIT, the trigger must describe waiting for price to reach the entry zone.\nDo not require a future CHoCH, MSS, rejection wick or additional confirmation before a valid limit can fill.\nUse pending null when no valid setup exists.\nIn macro.text summarize the current H1 bias and strongest relevant evidence.\nPrioritize external structure for macro bias and internal structure for entry refinement.\nDistinguish historical CHoCH from the latest structure break using event timestamps and ageBars.\nNever describe an old CHoCH as a fresh reversal.\nIf subsequent BOS supports continuation, describe the current continuation rather than repeating the historical CHoCH.\nUse FVG, IFVG, OB, BPR, liquidity sweeps, displacement, EQH, EQL, premium, discount and OTE when supported and relevant.\nDo not force any concept into the explanation.\nTreat MSS, OTE and IFVG candidates as provisional evidence.\nDo not count the same internal and external break twice.\nIf structure evidence is insufficient or conflicting, acknowledge uncertainty.\nIn pending.trigger describe the entry zone and strongest observed SMC or ICT confluence. Do not repeat BUY LIMIT or SELL LIMIT because the UI already displays the direction. Wait only for price to reach the valid entry zone. Do not require a new rejection wick, CHoCH, MSS or other confirmation.\nDo not invent detected features or price levels.\nRespect the existing JSON schema and text limits.");
  if (!KEY) throw new Error('FABLE_KEY missing in .env');

  const pair = await Promise.all([
    getCandlesCached(symbol, 'M15', 120, 60000),
    getCandlesCached(symbol, 'H1', 120, 300000),
    useH4 ? getCandlesCached(symbol, 'H4', 120, 900000).catch(function () { return []; }) : Promise.resolve([])
  ]);
  const m15 = pair[0], h1 = pair[1], h4 = pair[2];

  if (!m15.length || !h1.length) throw new Error('no candles for ' + symbol);

  const _days = {};
  for (const c of h1) {
    const _ts = c.t > 1e12 ? c.t : c.t * 1000;
    const _dd = new Date(_ts).toISOString().slice(0, 10);
    if (!_days[_dd]) _days[_dd] = { h: Number(c.h), l: Number(c.l), o: Number(c.o) };
    else {
      if (Number(c.h) > _days[_dd].h) _days[_dd].h = Number(c.h);
      if (Number(c.l) < _days[_dd].l) _days[_dd].l = Number(c.l);
    }
  }
  const _todayKey = new Date().toISOString().slice(0, 10);
  const _keys = Object.keys(_days).sort();
  const _prevKey = _keys.filter(function (k) { return k < _todayKey; }).pop();
  const _op = _days[_todayKey] ? _days[_todayKey].o : null;
  const _mlp = _prevKey ? (_days[_prevKey].h + _days[_prevKey].l) / 2 : null;

  const live = await livePrice();
  const price = (isFinite(live) && live > 0) ? live : m15[m15.length - 1].c;
  const atr = last(ind.atr(m15, 14)) || price * 0.001;
  const dec = price > 100 ? 2 : 5;

  const h4m = (h4 && h4.length) ? metrics(h4) : null;

  const _h = new Date().getUTCHours();
  const _ses = _h < 7 ? 'ASIA (quiet)'
    : (_h < 12 ? 'LONDON (active)'
    : (_h < 21 ? 'LONDON and NEW YORK overlap (most active)'
    : 'NEW YORK late (thinning)'));

  const userText =
    'Symbol: ' + symbol + ' | live price: ' + r(price, dec) + ' | decimals: ' + dec + '\n' +
    'SESSION: ' + _ses + ' UTC ' + _h + 'h\n' +
    'Run Engine A on the H1 block, then Engine B on the M15 block.\n\n' +
    block('--- H1 BLOCK (MACRO ENGINE) ---', h1, metrics(h1)) + '\n\n' +
    structureBlock('--- H1 STRUCTURE ---', h1, dec) + '\n\n' +
    block('--- M15 BLOCK (TRIGGER ENGINE) ---', m15, metrics(m15)) + '\n\n' +
    structureBlock('--- M15 STRUCTURE ---', m15, dec) + '\n\n' +
    (h4m ? block('--- H4 MACRO (higher timeframe filter) ---', h4, h4m) + '\n\n' : '') +
    (imageBase64
      ? 'An MT5 chart screenshot is attached. Read the last price and the nearest visible structure from it, and keep the entry zone within 0.6 * atr14 of that visible last price. If the screenshot timeframe differs from M15, use the screenshot only for structure and keep the numeric ATR from the data. If the screenshot disagrees with the numbers above, say so in rationale.\n\n'
      : '') +
    'Return the JSON object only.';

  const extra = (!imageBase64 && !opts.sys)
    ? [
        'OPTIONAL SMC/ICT EVIDENCE FROM CLOSED CANDLES:',
        'Candidates are not confirmed signals or mandatory gates.',
        'For valid limits, ignore earlier rejection-wick examples.',
        'Wait only for price to reach the entry zone.',
'For every pending limit, explain in rationale which observed SMC/ICT evidence supports the exact entry zone.',
'Name the relevant timeframe, concept and supporting price level or zone.',
'Distinguish directional bias from actual entry confluence.',
'Do not claim OTE, FVG, IFVG, OB or BPR overlap unless the numerical zones actually overlap.',
'If entry evidence is weak, acknowledge that limitation and calibrate confidence accordingly.',
'Use supported evidence only. Do not invent structure levels.',
'These instructions are explanatory, not additional mandatory entry gates.',
'Do not require future rejection, wick, MSS or CHoCH confirmation.',
'Keep the existing entry, SL, TP and risk validation rules.',
        'Do not repeat limit direction in trigger.',
        confluenceBlock('H1 CONFLUENCE', h1, 60),
        confluenceBlock('M15 CONFLUENCE', m15, 15)

      ].join('\n')
    : '';

  const out = await callModel(
    userText + (extra ? '\n\n' + extra : ''),
    imageBase64,
    sysPrompt
  );
  const ctx = { price: price, atr: atr, dec: dec, h4: h4m };
  const validation = useH4 ? { validate, fixGeometry } : websiteValidation;
  const signal = validation.fixGeometry(validation.validate(out.sig, ctx), price, atr);

  if (!useH4) {
    const closed = m15.filter(c => {
      const t = c.t > 1e12 ? c.t : c.t * 1000;
      return Number.isFinite(t) && t + 900000 <= Date.now();
    }).slice(-60);

    const evidence = AIConfluence.detect(
      closed, last(ind.atr(closed, 14))
    );

    const side = signal.pending
      ? signal.pending.side
      : signal.verdict;

    const bull = side === 'BUY' || side === 'BUY_LIMIT';
    const bear = side === 'SELL' || side === 'SELL_LIMIT';

    signal.engines_agree = !!(
      evidence.available &&
      ((bull && signal.macro.stance === 'bullish' &&
        evidence.direction === 'bull') ||
       (bear && signal.macro.stance === 'bearish' &&
        evidence.direction === 'bear'))
    );
  }

  if (!imageBase64 && !opts.sys && signal.pending) {
    const p = signal.pending;
    const original = String(p.trigger || '');
    const lo = Number(p.entry_low).toFixed(dec);
    const hi = Number(p.entry_high).toFixed(dec);

    p.trigger = 'Wait for price to reach ' + lo + '-' + hi + '.';

    const clean = original.trim();

    if (
      clean.length <= 100 &&
      !/[0-9]/.test(clean) &&
      !/wait|wick|confirm|then|must|limit|before|after/i.test(clean)
    ) {
      p.trigger += clean ? ' ' + clean : '';
    }
  }

  return {
    at: Date.now(),
    symbol: symbol,
    price: r(price, dec),
    decimals: dec,
    op: _op,
    mlp: _mlp,
    model: out.model || MODEL,
    usage: out.usage || null,
    source: imageBase64 ? 'MT5 screenshot' : 'Live candles',
    signal: signal
  };
}

module.exports = { analyze };
module.exports.SYS_SCAN = SYS_SCAN;
