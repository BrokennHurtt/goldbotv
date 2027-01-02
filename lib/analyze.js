'use strict';
const SMC = require('./smc');
const AIConfluence = require('./ai-confluence');
/* analyze.js v2 - WAIT with pending limit plan */

const { getCandles } = require('./market');
const ind = require('./ind');

const KEY = (process.env.FABLE_KEY || '').trim();
const BASE = (process.env.FABLE_BASE_URL || 'https://api.fableaiapi.com').replace(/\/+$/, '');
const MODEL = 'claude-fable-5-2';
const WEBSITE_MODEL = (process.env.WEBSITE_AI_MODEL || MODEL).trim();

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

async function livePrice(strict) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch('http://127.0.0.1:5001/price', { signal: ctrl.signal });
    if (strict && res.ok === false) return null;
    const j = await res.json();
    if (strict) return j && Number.isFinite(j.price) && j.price > 0 ? j : null;
    const v = Number(j.price);
    return isFinite(v) && v > 0 ? { ...j, price: v } : null;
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

function validatePending(p, price, atr, dec, preserveAnchors) {
  if (!p || typeof p !== 'object') return null;

  const side = String(p.side || '').toUpperCase();
  if (!['BUY_LIMIT','SELL_LIMIT'].includes(side)) return null;

  const positive = x =>
    x != null && (!preserveAnchors || ['string', 'number'].includes(typeof x)) && String(x).trim() !== '' &&
    Number.isFinite(Number(x)) && Number(x) > 0;

  if (![price,atr,p.entry_low,p.entry_high,
        p.stop_loss,p.tp1].every(positive)) return null;

  const lo = preserveAnchors ? Number(p.entry_low) : r(Number(p.entry_low),dec);
  const hi = preserveAnchors ? Number(p.entry_high) : r(Number(p.entry_high),dec);
  const sl = preserveAnchors ? Number(p.stop_loss) : r(Number(p.stop_loss),dec);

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

function waitResult(sig, conf, stance, macro, price, atr, dec, vm, preserveAnchors) {
  const pending = conf >= MIN_CONF
    ? validatePending(sig.pending, price, atr, dec, preserveAnchors)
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
    s,conf,stance,macro,price,atr,dec,vm,ctx.preserveAnchors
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
    x != null && (!ctx.preserveAnchors || ['string', 'number'].includes(typeof x)) && String(x).trim() !== '' &&
    Number.isFinite(Number(x)) && Number(x)>0;

  const e = sig.entry || {};

  if (![price,atr,e.low,e.high,sig.stop_loss,sig.tp1].every(positive))
    return reject('Invalid or missing entry, SL or TP1.');

  const el = ctx.preserveAnchors ? Number(e.low) : r(Number(e.low),dec);
  const eh = ctx.preserveAnchors ? Number(e.high) : r(Number(e.high),dec);
  const sl = ctx.preserveAnchors ? Number(sig.stop_loss) : r(Number(sig.stop_loss),dec);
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

/* ============================== MODEL CALL ============================== */

const WEBSITE_AI_TIMEOUT_MS = 180000;
const WEBSITE_AI_MAX_TOKENS = 32000;

function aiError(code, billingUncertain = false) {
  const error = new Error(code);
  return Object.assign(error, { code, billingUncertain });
}

function parseWebsiteSignal(text, diagnostic = {}) {
  const reject = reason => { diagnostic.parseFailure = reason; return null; };
  if (!text.trim()) return reject("NO_TEXT");
  let signal;
  try {
    signal = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return reject('INVALID_JSON');
  }
  if (!signal || typeof signal !== 'object' || Array.isArray(signal)) return reject("INVALID_OBJECT");
  const verdict = typeof signal.verdict === 'string' && signal.verdict.toUpperCase();
  const numeric = value => (typeof value === 'number' ||
    (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
  const positive = value => numeric(value) && Number(value) > 0;
  if (!['WAIT', 'BUY', 'SELL'].includes(verdict)) return reject("INVALID_VERDICT");
  if (
      !numeric(signal.confidence) || Number(signal.confidence) < 0 || Number(signal.confidence) > 100) return reject("INVALID_CONFIDENCE");
  if (verdict === 'WAIT') {
    const pending = signal.pending;
    if (pending === null) return signal;
    if (!pending || !['BUY_LIMIT', 'SELL_LIMIT'].includes(String(pending.side).toUpperCase()) ||
        ![pending.entry_low, pending.entry_high, pending.stop_loss, pending.tp1, pending.tp2].every(positive)) return reject("INVALID_PENDING");
  } else {
    const codes = [];
    if (!positive(signal.entry?.low)) codes.push('ENTRY_LOW_INVALID');
    if (!positive(signal.entry?.high)) codes.push('ENTRY_HIGH_INVALID');
    if (!positive(signal.stop_loss)) codes.push('STOP_LOSS_INVALID');
    if (!positive(signal.tp1)) codes.push('TP1_INVALID');
    if (!positive(signal.tp2)) codes.push('TP2_INVALID');
    if (signal.pending != null) codes.push('IMMEDIATE_PENDING_NON_NULL');
    if (codes.length) {
      diagnostic.invalidLevelCodes = codes;
      return reject('INVALID_LEVELS');
    }
  }
  return signal;
}

async function post(content, model, temp, sys, maxTokens, website) {
  const ctrl = new AbortController();
  const started = Date.now();
  const tid = setTimeout(() => ctrl.abort(), website ? WEBSITE_AI_TIMEOUT_MS : 60000);
  const metadata = { requestId: website?.requestId };
  const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
  try {
    const response = await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: model,
        max_tokens: maxTokens,
        // Website analysis preserves the gateway default thinking configuration.
        ...(website ? {} : { temperature: temp, thinking: { type: 'disabled' } }),
        system: String(sys || SYS),
        messages: [{
          role: 'user',
          content: [{
            type: 'text',
            text: 'STRICT: reply with ONLY one minified JSON object. No prose, no markdown, no code fences. Respect the word limits in the system prompt.'
          }].concat(content)
        }]
      }),
      signal: ctrl.signal,
      ...(website ? { redirect: 'error' } : {})
    });
    if (!website) return response;

    metadata.httpStatus = response.status;
    if (website.adaptive) metadata.validationStage = 'request_snapshot';
    metadata.providerRequestId = safeId(response.headers.get('request-id') || response.headers.get('x-request-id'));
    if (!response.ok) {
      // Drain the response without logging the body, and do not make another POST.
      await response.text();
      const code = response.status === 401 || response.status === 403 ? 'AI_PROVIDER_AUTH'
        : response.status === 429 || response.status === 402 ? 'AI_QUOTA'
          : response.status === 504 ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_UNAVAILABLE';
      throw aiError(code, response.status >= 500);
    }

    let result;
    try {
      result = await response.json();
    } catch (error) {
      if (ctrl.signal.aborted || !(error instanceof SyntaxError)) throw error;
      throw aiError('AI_INVALID_RESPONSE', true);
    }
    metadata.providerRequestId ||= safeId(result?.id);
    metadata.stopReason = safeId(result?.stop_reason);
    metadata.inputTokens = Number.isFinite(result?.usage?.input_tokens) ? result.usage.input_tokens : undefined;
    metadata.outputTokens = Number.isFinite(result?.usage?.output_tokens) ? result.usage.output_tokens : undefined;
    const blocks = Array.isArray(result?.content) ? result.content : [];
    const text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text).join('\n');
    metadata.blockTypes = blocks.map(b => ["text", "thinking", "redacted_thinking", "tool_use"].includes(b?.type) ? b.type : "other");
    metadata.textLength = text.length;
    let sig;
    if (website.btc) {
      try { sig = require('./btc-analysis').validateBtcSignal(JSON.parse(text.trim()), website.market)?.signal; }
      catch (_) { metadata.parseFailure = 'INVALID_JSON'; }
    } else if (website.adaptive) {
      try {
        const raw = JSON.parse(text.trim());
        const checked = require('./ai-adaptive').validateContext(raw, website.market);
        if (checked.valid) sig = checked.signal;
        else metadata.parseFailure = checked.reason;
      } catch {
        metadata.parseFailure = 'INVALID_JSON';
      }
    } else {
      sig = parseWebsiteSignal(text, metadata);
    }
    if (!sig) throw aiError(result?.stop_reason === 'max_tokens'
      ? 'AI_OUTPUT_LIMIT' : 'AI_INVALID_RESPONSE', true);
    return { sig, usage: result.usage, model: result.model };
  } catch (error) {
    if (!website) throw error;
    const failure = ctrl.signal.aborted ? aiError('AI_TIMEOUT', true)
      : typeof error.code === 'string' && /^AI_/.test(error.code) ? error
        : aiError('AI_CONNECTION_INTERRUPTED', true);
    metadata.errorCode = failure.code;
    throw failure;
  } finally {
    clearTimeout(tid);
    if (website) console.log('[website-ai-provider]', JSON.stringify({
      ...metadata, latencyMs: Date.now() - started
    }));
  }
}

const _cc = new Map();

async function getCandlesCached(sym, tf, n, ttl, strict = false) {
  const k = sym + '|' + tf + '|' + n + (strict ? '|website' : '');
  const now = Date.now();
  const h = _cc.get(k);
  if (h && now - h.t < ttl) return h.v;
  const v = await getCandles(sym, tf, n, strict);
  _cc.set(k, { t: now, v: v });
  return v;
}

async function callModel(userText, imageBase64, sys, maxTokens, website) {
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
  if (website) {
    if (![MODEL, 'claude-opus-5-5', 'claude-opus-5-6'].includes(WEBSITE_MODEL)) throw aiError('ANALYSIS_UNAVAILABLE');
    return post(content, WEBSITE_MODEL, 0, sys, maxTokens, website);
  }

  let res = await post(content, MODEL, 0, sys, maxTokens);
  if (!res.ok) {
    const t = await res.text();
    if (/model/i.test(t)) {
      res = await post(content, MODEL, 0, sys, maxTokens);
      if (!res.ok) throw new Error('Gateway HTTP ' + res.status);
    } else {
      throw new Error('Gateway HTTP ' + res.status);
    }
  }

  const j = await res.json();
  const blocks = j.content || [];
  console.log('[an] stop', j.stop_reason, 'blocks', blocks.map((c) => c.type + ':' + ((c.text || c.thinking || '').length)).join(','));

  const textAll = blocks.map((c) => c.text || c.thinking || '').join('\n');
  const text = blocks.filter((c) => c.type === 'text').map((c) => c.text || '').join('\n') || textAll;
  if (/Out of tokens/i.test(text)) throw new Error('Upstream quota exceeded');

  const sig = parseSignal(pickJson(text));
  if (!sig) {
    console.log('[an] FAIL stop=' + j.stop_reason + ' len=' + text.length);
    throw new Error('Model returned unparseable JSON');
  }

  return { sig: sig, usage: j.usage, model: j.model };
}

/* ============================== MAIN ============================== */

function closedCandles(candles, minutes, now) {
  return candles.filter(candle => {
    const opened = Number(candle.t);
    const timestamp = opened > 1e12 ? opened : opened * 1000;
    return timestamp > 0 && timestamp + minutes * 60000 <= now;
  }).slice(-60);
}

function zoneStatus(candles, zone, formedAt) {
  const later = candles.slice(formedAt + 1);
  if (later.some(c => zone.side === 'bull' ? c.c < zone.low : c.c > zone.high))
    return 'invalidated';
  return later.some(c => c.l <= zone.high && c.h >= zone.low) ? 'touched' : 'untouched';
}

function websiteOrderBlocks(candles) {
  if (candles.length < 25) return { blocks: [], invalidated: [] };
  let range = 0;
  for (let i = candles.length - 14; i < candles.length; i++) {
    const c = candles[i], prev = candles[i - 1].c;
    range += Math.max(c.h - c.l, Math.abs(c.h - prev), Math.abs(c.l - prev));
  }
  if (!(range > 0)) return { blocks: [], invalidated: [] };
  const blocks = [];
  const invalidated = [];
  for (const side of ['bull', 'bear']) {
    for (let i = candles.length - 1; i >= 20; i--) {
      const body = candles[i].c - candles[i].o;
      if ((side === 'bull' ? body : -body) < 1.2 * range / 14) continue;
      const prior = candles.slice(Math.max(0, i - 8), i).reverse()
        .find(c => side === 'bull' ? c.c < c.o : c.c > c.o);
      if (!prior) continue;
      const zone = { side, kind: 'OB', low: Math.min(prior.o, prior.c), high: Math.max(prior.o, prior.c) };
      const status = zoneStatus(candles, zone, i);
      if (status === 'invalidated') { invalidated.push({ ...zone, status, i }); continue; }
      blocks.push({ ...zone, status, i });
      break;
    }
  }
  return { blocks, invalidated };
}

function websiteBprs(gaps) {
  const eligible = gaps.filter(g => Number.isInteger(g.i) && g.status !== 'invalidated');
  return SMC.bprs(eligible).slice(-3).map(zone => ({ ...zone, side: 'both', kind: 'BPR' }));
}

function websiteStructure(tf, candles, price) {
  const data = AIConfluence.detect(candles, last(ind.atr(candles, 14)));
  if (!data.available) return { tf, data, zones: [], levels: [] };
  // Shared FVG detection supplies the formation candle index used by BPR.
  const gaps = SMC.fvgs(candles, candles.length).map(g => {
    const zone = { ...g, side: g.type, kind: 'FVG' };
    return { ...zone, status: zoneStatus(candles, zone, g.i) };
  });
  const orderBlocks = websiteOrderBlocks(candles);
  const candidates = data.ifvgCandidates.map(z=>({
    ...z, kind: 'IFVG candidate', status: zoneStatus(candles, z, z.i)
  }));
  const zones = [
    ...gaps.filter(g => g.status !== 'invalidated').slice(-5),
    ...orderBlocks.blocks,
    ...websiteBprs(gaps.slice(-20)),
    ...candidates
  ].filter(z => z.status !== 'invalidated');
  const levels = [data.externalStructure, data.internalStructure].flatMap(s => [
    ...s.highs.map(x => ({ side: 'bear', kind: 'swing high', low: x.price, high: x.price })),
    ...s.lows.map(x => ({ side: 'bull', kind: 'swing low', low: x.price, high: x.price }))
  ]);
  const range = data.range && {
    ...data.range,
    location: price > data.range.mid ? 'premium' : price < data.range.mid ? 'discount' : 'equilibrium'
  };
  const invalidated = [...gaps, ...orderBlocks.invalidated, ...candidates].filter(z=>z.status==='invalidated');
  return { tf, data: { ...data, range }, zones, levels, invalidated };
}

function entryEvidence(structures, side, low, high, dec) {
  const direction = side.startsWith('BUY') ? 'bull' : 'bear';
  const overlaps = (a, b) => a.low <= b.high && a.high >= b.low;
  const entry = { low, high };
  const fits = z => (z.side === direction || z.side === 'both') && overlaps(z, entry);
  const zones = structures.flatMap(s => s.zones.filter(fits).map(z => ({ ...z, tf: s.tf })));
  const levels = structures.flatMap(s => s.levels.filter(fits).map(z => ({ ...z, tf: s.tf })));
  const primary = zones.find(z => z.tf === 'M15') || zones[0] || levels[0];
  if (!primary) return '';
  const intersection = { low: Math.max(low, primary.low), high: Math.min(high, primary.high) };
  const secondary = zones.find(z => z.kind !== primary.kind && overlaps(z, intersection));
  const describe = z => {
    const label = z.side === 'both' || z.kind.startsWith('swing') ? '' : z.side === 'bull' ? 'bullish ' : 'bearish ';
    const bounds = z.low === z.high ? r(z.low, dec) : r(z.low, dec) + '–' + r(z.high, dec);
    return z.tf + ' ' + label + z.kind + ' ' + bounds + (z.status ? ' (' + z.status + ')' : '');
  };
  return describe(primary) + (secondary ? ' + ' + describe(secondary) : '');
}

function marketTimestamp(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))) {
    const n = Number(value);
    return n >= 1e12 ? n : n * 1000;
  }
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    ? Date.parse(value) : NaN;
}

function checkWebsiteWeekend(now) {
  // Only the stable weekend closure can be classified without the bridge's session identity.
  const utc = new Date(now);
  if (utc.getUTCDay() === 6 || (utc.getUTCDay() === 0 && utc.getUTCHours() < 21))
    throw aiError('MARKET_CLOSED');
}

function websiteFreshness(quote, m15, h1, now) {
  checkWebsiteWeekend(now);
  if (!Number.isFinite(quote?.price) || quote.price <= 0) throw aiError('MARKET_DATA_UNAVAILABLE');
  const slot = 15 * 60000;
  if ((quote.bid !== undefined || quote.ask !== undefined) &&
      (!Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) ||
       quote.bid <= 0 || quote.bid > quote.ask))
    throw aiError('MARKET_DATA_STALE');
  const sourceTime = ['time_msc', 'timestamp', 'time', 'ts']
    .find(key => Object.hasOwn(quote, key));
  if (sourceTime !== undefined) {
    const at = marketTimestamp(quote[sourceTime]);
    if (!Number.isFinite(at) || at <= 0 || at > now || now - at > slot)
      throw aiError('MARKET_DATA_STALE');
  }
  for (const [bars, minutes] of [[m15, 15], [h1, 60]]) {
    const span = minutes * 60000;
    if (!Array.isArray(bars) || !bars.length) throw aiError('MARKET_DATA_STALE');
    const opens = bars.map(c => {
      if (!c || ![c.o, c.h, c.l, c.c].every(value => Number.isFinite(value) && value > 0) ||
          c.h < Math.max(c.o, c.l, c.c) || c.l > Math.min(c.o, c.h, c.c) ||
          !Number.isSafeInteger(c.t))
        throw aiError('MARKET_DATA_STALE');
      return marketTimestamp(c.t);
    });
    if (opens.some((at, i) => !Number.isFinite(at) || at <= 0 || at > now || (i && at <= opens[i - 1])))
      throw aiError('MARKET_DATA_STALE');
    const lastClosed = opens.findLast(at => at + span <= now);
    // Permit one skipped candle plus the current forming interval.
    if (lastClosed === undefined || now - (lastClosed + span) >= 2 * span)
      throw aiError('MARKET_DATA_STALE');
  }
  return sourceTime === undefined ? ['Provider quote timestamp unavailable; quote age could not be verified.'] : [];
}

function websiteTradeGeometry(raw, price) {
  const trade = raw.pending || raw;
  const side = String(raw.pending?.side || raw.verdict).toUpperCase();
  if (side === 'WAIT') return null;
  if (raw.pending && [raw.entry?.low, raw.entry?.high, raw.stop_loss, raw.tp1, raw.tp2]
    .some((value,i) => value != null && Number(value) !== 0 &&
      Number(value) !== Number([trade.entry_low, trade.entry_high, trade.stop_loss, trade.tp1, trade.tp2][i])))
    return 'WAIT has conflicting immediate and pending levels.';
  const [low, high, sl, tp1, tp2] = (raw.pending
    ? [trade.entry_low, trade.entry_high, trade.stop_loss, trade.tp1, trade.tp2]
    : [trade.entry.low, trade.entry.high, trade.stop_loss, trade.tp1, trade.tp2]).map(Number);
  const buy = side.startsWith('BUY');
  if (high < low || (buy ? sl >= low || tp1 <= high || tp2 < tp1 : sl <= high || tp1 >= low || tp2 > tp1))
    return 'Trade levels have inconsistent entry, stop or target geometry.';
  if (raw.pending ? (buy ? high >= price : low <= price) : (price < low || price > high))
    return 'Trade type and entry zone are inconsistent with the current quote.';
  return null;
}

function websiteInvalidation(raw, side, entry, structures, dec) {
  const text = typeof raw.invalidation === 'string' ? raw.invalidation.trim() : '';
  const buy = side.startsWith('BUY');
  const rationale = String(raw.rationale || '');
  if ((buy ? /\b(?:wait(?:ing)?\s+to|to|then|we (?:will )?)\s+sell\b|\bshort (?:entry|setup)\b/i :
    /\b(?:wait(?:ing)?\s+to|to|then|we (?:will )?)\s+buy\b|\blong (?:entry|setup)\b/i).test(rationale))
    return 'The rationale proposes the opposite trade direction.';
  const conditions = [...text.matchAll(/\b(above|below|over|under|breaks?\s+(?:up|down)\s+(?:through|past))\s+(?:(H1|M15)\s+)?(?:(protected high|protected low|swing high|swing low|BOS|CHoCH)\s+(?:at\s+)?)?\$?([\d,]+(?:\.\d+)?)/gi)];
  if (!text || !conditions.length) return 'The trade has no verifiable directional invalidation condition.';
  for (const [condition, word, tf, reference, number] of conditions) {
    const level = Number(number.replace(/,/g, ''));
    const up = /above|over|up/i.test(word);
    if (!Number.isFinite(level) || level <= 0) return 'The invalidation contains an invalid price level.';
    if (reference) {
      const references = structures.filter(s=>!tf || s.tf===tf.toUpperCase()).flatMap(s=>
        [s.data.externalStructure,s.data.internalStructure].filter(Boolean).flatMap(d=>{
          switch(reference.toLowerCase()){
            case 'protected high': return [d.protectedHigh?.price];
            case 'protected low': return [d.protectedLow?.price];
            case 'swing high': return (d.highs || []).map(level=>level.price);
            case 'swing low': return (d.lows || []).map(level=>level.price);
            default: return (d.events || []).filter(x=>x.type.toUpperCase()===reference.toUpperCase()).map(x=>x.level);
          }
        }));
      if (!references.some(v=>Math.abs(v-level)<=0.5*10**-dec+1e-8))
        return 'The required invalidation references a level that the detector output could not verify.';
    }
    const clause = text.split(/[;.!?]\s+/).find(part => part.includes(condition)) || text;
    const beforeEntry = entry.pending && /\b(?:before (?:entry|fill|a fill)|without (?:a )?fill|unfilled|missed[- ]entry|prior to (?:entry|fill))\b/i.test(clause);
    if (beforeEntry && (buy ? up && level > entry.high : !up && level < entry.low)) continue;
    if (buy ? up || level >= entry.low : !up || level <= entry.high)
      return 'The invalidation direction or level contradicts the proposed trade.';
  }
  return null;
}

function websiteClaimAudit(raw, structures, entry, dec) {
  const blocks = new Set(), warnings = new Set();
  const tolerance = 0.5 * 10 ** -dec + 1e-8;
  const near = (a, b) => Math.abs(a - b) <= tolerance;
  const overlap = (a, b) => a.low <= b.high + tolerance && a.high >= b.low - tolerance;
  const kindPattern = /\b(IFVG|FVG|OB|BPR|BOS|CHoCH|MSS|OTE|liquidity sweep|premium|discount)\b/gi;
  const texts = [[raw.macro?.text, false], [raw.rationale, true], [raw.pending?.trigger, true], [raw.invalidation, true]];
  for (const [text, tradeText] of texts) for (const clause of String(text || '').split(/[;!?]|\.\s+/)) {
    const tfs = [...new Set(clause.match(/\b(?:M15|H1)\b/gi)?.map(tf => tf.toUpperCase()) || [])];
    const bars = tfs.length === 1 ? structures.filter(s => s.tf === tfs[0]) : structures;
    const bounds = [...clause.matchAll(/\b(\d{2,}(?:\.\d+)?)\s*[-–]\s*(\d{2,}(?:\.\d+)?)/g)]
      .map(m => ({low:Number(m[1]),high:Number(m[2])}));
    const claims = [...clause.matchAll(kindPattern)];
    for (const claim of claims) {
      const kind = claim[0].toUpperCase();
      const label = (tfs.length === 1 ? tfs[0] + ' ' : '') + kind;
      const local = clause.slice(0, claim.index);
      const direction = /\bbull(?:ish)?\s*$/i.test(local) ? 'bull' : /\bbear(?:ish)?\s*$/i.test(local) ? 'bear' : null;
      const tail = clause.slice(claim.index + claim[0].length);
      const level = tail.match(/^\s*(?:up|down)?\s*(?:at |above |below |near |@|:)?\s*(\d{2,}(?:\.\d+)?)/i);
      const aged = tail.match(/\b(\d+)\s+(?:closed\s+)?bars?\s+(?:ago|old)\b/i);
      const dated = tail.match(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/);
      const exactBounds = tail.match(/^\s*(?:at |zone at |zone |near |:)?\s*(\d{2,}(?:\.\d+)?)\s*[-–]\s*(\d{2,}(?:\.\d+)?)/i);
      const band = exactBounds ? {low:Number(exactBounds[1]),high:Number(exactBounds[2])} :
        claims.length === 1 && bounds.length === 1 && !overlap(bounds[0],entry) ? bounds[0] : null;
      const zones = bars.flatMap(s => [...s.zones,...(s.invalidated || [])].filter(z => z.kind.toUpperCase().startsWith(kind)));
      const evidence = bars.flatMap(s => {
        const d = s.data;
        if (kind === 'OTE') return Object.entries(d.oteCandidates || {}).map(([side,[low,high]]) => ({side,low,high,status:'candidate'}));
        if (kind === 'PREMIUM' || kind === 'DISCOUNT') return d.range ? [{location:d.range.location}] : [];
        if (kind === 'LIQUIDITY SWEEP') return [d.externalLiquidity,d.internalLiquidity].flatMap(x=>x?.sweeps || []);
        if (['BOS','CHOCH','MSS'].includes(kind)) return [d.externalStructure,d.internalStructure]
          .flatMap(x=>x?.events || []).filter(x=>kind==='MSS'?x.mssCandidate:x.type.toUpperCase()===kind);
        return [];
      });
      if (kind === 'PREMIUM' || kind === 'DISCOUNT') {
        if (evidence.length && evidence.every(x=>x.location!==kind.toLowerCase())) warnings.add(label + ' differs from the detector range.');
        continue;
      }
      const refs = [...zones,...evidence];
      const sameLocation = refs.filter(z => band ? Number.isFinite(z.low) && overlap(z,band) :
        level && Number.isFinite(z.level) ? near(z.level,Number(level[1])) : true);
      const supported = sameLocation.filter(z=>(!direction || !z.side || z.side==='both' || z.side===direction) &&
        (!band || (near(z.low,band.low) && near(z.high,band.high))) &&
        (!dated || Date.parse(z.at)===Date.parse(dated[0])) && (!aged || z.ageBars===Number(aged[1])) &&
        (!/\buntouched\b/i.test(clause) || z.status==='untouched') && z.status!=='invalidated');
      const candidate = ['MSS','OTE','IFVG'].includes(kind);
      const confirmed = candidate && /\bconfirmed\s*$/i.test(local);
      const overlapClaim = /\boverlap(?:s|ping)?\b/i.test(clause);
      const explicitlyEssential = tradeText && /\b(?:only (?:basis|reason)|depends on|sole (?:basis|reason)|entry (?:at|inside)|where .*overlap)\b/i.test(clause);
      const disjoint = tradeText && overlapClaim && band && !overlap(band,entry) &&
        /\b(?:entry|zone|where)\b/i.test(clause);
      const contradicted = confirmed || (sameLocation.length && !supported.length) ||
        (explicitlyEssential && sameLocation.some(z=>Number.isFinite(z.low)) &&
          sameLocation.every(z=>!overlap(z,entry)) && !/\b(?:retest|breakout)\b/i.test(clause));
      if (disjoint || (explicitlyEssential && contradicted)) blocks.add(label + ' contradicts the essential entry evidence.');
      else if (contradicted) warnings.add(label + ' direction, boundaries, timing or confirmation differs from supplied evidence.');
      else if (!supported.length) warnings.add(label + ' could not be verified from the supplied detector output.');
    }
  }
  return {blocks:[...blocks],warnings:[...warnings]};
}

function hardenWebsite(raw, signal, structures, price, dec) {
  const geometry = websiteTradeGeometry(raw,price);
  const side = signal.pending?.side || signal.verdict;
  const trade = signal.pending || signal;
  const entry = signal.pending
    ? {low:trade.entry_low,high:trade.entry_high,pending:true}
    : {low:trade.entry.low,high:trade.entry.high,pending:false};
  const rawSide = String(raw.pending?.side || raw.verdict).toUpperCase();
  const rawEntry = raw.pending ? {low:Number(raw.pending.entry_low),high:Number(raw.pending.entry_high),pending:true} :
    {low:Number(raw.entry?.low),high:Number(raw.entry?.high),pending:false};
  const invalidation = rawSide==='WAIT' ? null : websiteInvalidation(raw,rawSide,side==='WAIT'?rawEntry:entry,structures,dec);
  const evidence = websiteClaimAudit(raw,structures,side==='WAIT'?rawEntry:entry,dec);
  const blocks = [geometry,invalidation,...evidence.blocks].filter(Boolean);
  if (blocks.length) {
    Object.assign(signal,{verdict:'WAIT',pending:null,rr_tp1:0,rr_tp2:0,invalidation:'',
      tp1_adjusted:false,rationale:blocks.join(' ')});
    fixGeometry(signal);
  }
  return {blocks,warnings:evidence.warnings};
}

function engineExplanation(signal, m15) {
  const stance = signal.macro.stance;
  const side = signal.pending?.side || signal.verdict;
  const direction = side.startsWith('BUY') ? 'bull' : side.startsWith('SELL') ? 'bear' : null;
  const aligned = m15.available && direction &&
    m15.direction === direction && stance === (direction === 'bull' ? 'bullish' : 'bearish');
  const summary = 'H1 bias: ' + stance + '; M15 external structure: ' +
    (!m15.available ? 'unavailable' : m15.direction === 'bull' ? 'bullish' :
      m15.direction === 'bear' ? 'bearish' : 'no confirmed direction') + '.';
  if (!m15.available)
    return { agree: false, text: summary + (m15.reason ? ' ' + m15.reason + '.' : '') };
  if (!direction) return { agree: false, text: summary + ' No valid setup to align.' };
  if (aligned) return { agree: true, text: summary + ' Both support the setup.' };
  return { agree: false, text: summary + ' The ' + (direction === 'bull' ? 'buy' : 'sell') +
    ' setup lacks alignment with both engines.' };
}

function explainWebsite(signal, raw, structures, price, dec) {
  const [m15, h1] = structures;
  const engines = engineExplanation(signal, m15.data);
  signal.engines_agree = engines.agree;
  const latest = h1.data.externalStructure?.latestBreak;
  const range = h1.data.range;
  signal.macro.text = 'H1 macro bias: ' + signal.macro.stance + '.' +
    (latest ? ' Last external ' + latest.type + ' ' + (latest.side === 'bull' ? 'up' : 'down') +
      ' at ' + r(latest.level, dec) + ' (' + latest.ageBars + ' closed bars ago, ' + latest.at + ').' :
      ' No confirmed external break in the H1 evidence.') +
    (range ? ' Quote ' + price + ' is ' +
      (range.location === 'premium' ? 'above' : range.location === 'discount' ? 'below' : 'at') +
      ' the H1 midpoint ' + range.mid + ' (' + range.location + ').' : '');
  const pending = signal.pending;
  if (!pending && signal.verdict === 'WAIT') {
    const rawHadSetup = raw.pending || ['BUY', 'SELL'].includes(String(raw.verdict).toUpperCase());
    signal.rationale = (rawHadSetup
      ? (signal.rationale.startsWith('Pending setup rejected') ? 'Pending setup rejected by entry, SL or target validation.' : signal.rationale)
      : 'No valid setup proposed.') + ' ' + engines.text;
    return;
  }
  const plan = pending || signal;
  const proposed = pending && String(raw.verdict).toUpperCase() === 'WAIT' ? raw.pending : raw;
  const low = pending ? pending.entry_low : signal.entry.low;
  const high = pending ? pending.entry_high : signal.entry.high;
  const observed = entryEvidence(structures, pending?.side || signal.verdict, low, high, dec);
  const adjustments = ['tp1', 'tp2'].filter(k => Number(proposed?.[k]) !== plan[k]).map(k => {
    const before = proposed?.[k];
    return k.toUpperCase() + ' adjusted from ' +
      (before != null && Number.isFinite(Number(before)) ? Number(before) : 'missing/invalid') +
      ' to ' + plan[k] + ' for risk/reward.';
  });
  signal.rationale = [
    observed ? 'Observed entry evidence: ' + observed + '.' : 'No verified structural evidence overlaps the entry.',
    ...adjustments, engines.text
  ].join(' ').slice(0, 600);
  if (pending) {
    signal.macro.text = [engines.text, ...adjustments, signal.macro.text].join(' ').slice(0, 400);
    const wait = 'Wait for price to reach ' + low + '–' + high + '.';
    pending.trigger = observed && observed.length + wait.length + 2 <= 160
      ? observed + '. ' + wait
      : wait + (observed ? ' See verified entry evidence in rationale.' : '');
  }
}

async function loadAnalysisMarket(symbol, useH4) {
  if (!useH4) checkWebsiteWeekend(Date.now());
  const [m15, h1, h4] = await Promise.all([
    getCandlesCached(symbol, 'M15', 120, 60000, !useH4),
    getCandlesCached(symbol, 'H1', 120, 300000, !useH4),
    useH4 ? getCandlesCached(symbol, 'H4', 120, 900000).catch(() => []) : Promise.resolve([])
  ]);
  const live = await livePrice(!useH4);
  const now = Date.now();
  const freshnessWarnings = useH4 ? [] : websiteFreshness(live, m15, h1, now);
  return {m15, h1, h4, live, now, freshnessWarnings};
}

async function checkWebsiteMarket(symbol) {
  await loadAnalysisMarket(symbol, false);
}

async function analyze(symbol, imageBase64) {
  const opts = arguments[2] || {}; const useH4 = !!(imageBase64 || opts.sys);
  const sysPrompt = opts.sys || (imageBase64 ? SYS : SYS.replace("H1, M15 and H4 data", "H1 and M15 data").replace("Name the last BOS or CHoCH.", "Describe the current H1 structure using the strongest relevant evidence. Do not force BOS or CHoCH.") + "\n\nSMC AND ICT LIMIT ENTRY ANALYSIS:\nEvaluate H1 and M15 only using the supplied candle data. H1 determines macro bias and M15 determines entry structure. Do not infer H4 conditions.\nEvaluate BOS, CHoCH, MSS, FVG, IFVG, Order Blocks, BPR, liquidity sweeps, equal highs and lows, displacement, premium and discount, OTE, internal and external liquidity, and inducement.\nOnly report evidence supported by the supplied data.\nTreat additional concepts as optional confluence, not mandatory entry gates.\nMissing optional confluence must not by itself cause WAIT.\nDo not double count correlated structure signals.\nPrefer the nearest valid structural entry zone with acceptable risk reward.\nPreserve all existing entry geometry and risk rules.\nFor a valid pending BUY_LIMIT or SELL_LIMIT, the trigger must describe waiting for price to reach the entry zone.\nDo not require a future CHoCH, MSS, rejection wick or additional confirmation before a valid limit can fill.\nUse pending null when no valid setup exists.\nIn macro.text summarize the current H1 bias and strongest relevant evidence.\nPrioritize external structure for macro bias and internal structure for entry refinement.\nDistinguish historical CHoCH from the latest structure break using event timestamps and ageBars.\nNever describe an old CHoCH as a fresh reversal.\nIf subsequent BOS supports continuation, describe the current continuation rather than repeating the historical CHoCH.\nUse FVG, IFVG, OB, BPR, liquidity sweeps, displacement, EQH, EQL, premium, discount and OTE when supported and relevant.\nDo not force any concept into the explanation.\nTreat MSS, OTE and IFVG candidates as provisional evidence.\nDo not count the same internal and external break twice.\nIf structure evidence is insufficient or conflicting, acknowledge uncertainty.\nIn pending.trigger describe the entry zone and strongest observed SMC or ICT confluence. Do not repeat BUY LIMIT or SELL LIMIT because the UI already displays the direction. Wait only for price to reach the valid entry zone. Do not require a new rejection wick, CHoCH, MSS or other confirmation.\nDo not invent detected features or price levels.\nRespect the existing JSON schema and text limits.");
  if (!KEY) throw new Error('FABLE_KEY missing in .env');

  const { m15, h1, h4, live, now, freshnessWarnings } = await loadAnalysisMarket(symbol, useH4);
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

  const price = live?.price ?? m15[m15.length - 1].c;
  const atrInput = useH4 ? m15 : m15.filter(c => marketTimestamp(c.t) + 900000 <= now);
  const atr = last(ind.atr(atrInput, 14)) || price * 0.001;
  const dec = price > 100 ? 2 : 5;

  const h4m = (h4 && h4.length) ? metrics(h4) : null;
  const h1Input = useH4 ? h1 : closedCandles(h1, 60, now);
  const m15Input = useH4 ? m15 : closedCandles(m15, 15, now);
  if (!h1Input.length || !m15Input.length) throw new Error('No closed candles for ' + symbol);
  const structures = useH4 ? [] : [
    websiteStructure('M15', m15Input, price), websiteStructure('H1', h1Input, price)
  ];

  const _h = new Date().getUTCHours();
  const _ses = _h < 7 ? 'ASIA (quiet)'
    : (_h < 12 ? 'LONDON (active)'
    : (_h < 21 ? 'LONDON and NEW YORK overlap (most active)'
    : 'NEW YORK late (thinning)'));

  const userText =
    'Symbol: ' + symbol + ' | live price: ' + r(price, dec) + ' | decimals: ' + dec + '\n' +
    'SESSION: ' + _ses + ' UTC ' + _h + 'h\n' +
    'Run Engine A on the H1 block, then Engine B on the M15 block.\n\n' +
    block('--- H1 BLOCK (MACRO ENGINE) ---', h1Input, metrics(h1Input)) + '\n\n' +
    (useH4 ? structureBlock('--- H1 STRUCTURE ---', h1, dec) : '') + '\n\n' +
    block('--- M15 BLOCK (TRIGGER ENGINE) ---', m15Input, metrics(m15Input)) + '\n\n' +
    (useH4 ? structureBlock('--- M15 STRUCTURE ---', m15, dec) : '') + '\n\n' +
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
        'Use indexed structural zones below. OTE and IFVG are provisional; inducement is unconfirmed unless directly evidenced. Premium/discount uses the supplied live quote.',
        'Keep the observed entry and SL anchors. A BUY_LIMIT zone must be strictly below the quote and a SELL_LIMIT zone strictly above it. An immediate entry must contain the quote. Never shift the zone or SL to make a setup pass.',
        ...structures.map(s => s.tf + ' CONFLUENCE ' + JSON.stringify({
          ...s.data, fvg: undefined, zones: s.zones
        }))

      ].join('\n')
    : '';

  const out = await callModel(
    userText + (extra ? '\n\n' + extra : ''),
    imageBase64,
    sysPrompt,
    useH4 ? 8000 : WEBSITE_AI_MAX_TOKENS,
    useH4 ? null : { requestId: opts.requestId }
  );
  const ctx = { price: price, atr: atr, dec: dec, h4: h4m };
  const signal = fixGeometry(validate(out.sig, { ...ctx, preserveAnchors: !useH4 }), price, atr);
  if (!useH4) {
    const review = hardenWebsite(out.sig, signal, structures, price, dec);
    explainWebsite(signal, out.sig, structures, price, dec);
    signal.rationale = [...review.blocks, ...review.warnings, ...freshnessWarnings,
      ...(review.blocks.length ? [] : [signal.rationale])].join(' ').slice(0,600);
  }

  return {
    at: Date.now(),
    symbol: symbol,
    price: r(price, dec),
    decimals: dec,
    op: _op,
    mlp: _mlp,
    model: out.model || (useH4 ? MODEL : WEBSITE_MODEL),
    usage: out.usage || null,
    source: imageBase64 ? 'MT5 screenshot' : 'Live candles',
    signal: signal
  };
}

module.exports = { analyze, checkWebsiteMarket };
module.exports.SYS_SCAN = SYS_SCAN;

async function loadAdaptiveQuote() {
  let response;
  try {
    response = await fetch('http://127.0.0.1:5001/price/paired', {
      signal: AbortSignal.timeout(1500), redirect: 'error'
    });
    if (!response.ok) throw new Error('Quote unavailable');
    response = await response.json();
  } catch {
    throw aiError('MARKET_DATA_UNAVAILABLE');
  }
  const {bid,ask,sourceAt:at,symbol,source} = response ?? {};
  if (symbol !== 'XAUUSD' || source !== 'exness_ws' ||
      ![bid,ask].every(v => Number.isFinite(v) && v > 0) || bid > ask)
    throw aiError('MARKET_DATA_UNAVAILABLE');
  const now = Date.now();
  if (!Number.isSafeInteger(at) || at <= 0 || at > now || now-at > 20000)
    throw aiError('MARKET_DATA_STALE');
  return {bid,ask,at};
}

async function loadAdaptiveMarket(symbol) {
  if (symbol !== 'XAUUSD')
    throw aiError('MARKET_DATA_UNAVAILABLE');

  checkWebsiteWeekend(Date.now());

  const { getAdaptiveCandles } = require('./market');
  const frames = { H4:240, H1:60, M15:15, M5:5 };
  const candles = {};

  for (const [tf, minutes] of Object.entries(frames)) {
    const bars = await getAdaptiveCandles(tf, 120);
    const now = Date.now();
    let previous = 0;

    for (const c of bars) {
      const at = marketTimestamp(c.t);

      if (!Number.isFinite(at) || at <= previous || at > now ||
          ![c.o,c.h,c.l,c.c].every(v => Number.isFinite(v) && v > 0) ||
          c.h < Math.max(c.o,c.l,c.c) ||
          c.l > Math.min(c.o,c.h,c.c))
        throw aiError('MARKET_DATA_STALE');

      previous = at;
    }

    const span = minutes * 60000;

    candles[tf] = bars.map(c => ({
      at: marketTimestamp(c.t),
      o:c.o, h:c.h, l:c.l, c:c.c
    })).filter(c => c.at + span <= now);

    const closed = candles[tf];
    const latest = closed[closed.length - 1];

    if (closed.length < 60 || !latest ||
        now - (latest.at + span) >= 2 * span)
      throw aiError('MARKET_DATA_STALE');
  }

  const quote = await loadAdaptiveQuote();

  return {
    symbol,
    at: Date.now(),
    quote,
    candles
  };
}

async function analyzeAdaptive(symbol, opts = {}) {
  if (!KEY) throw aiError('ANALYSIS_UNAVAILABLE');

  const market = await loadAdaptiveMarket(symbol);
  const { SYSTEM, SCHEMA } = require('./ai-knowledge');

  const input = {
    symbol: market.symbol,
    snapshot_at: new Date(market.at).toISOString(),
    quote: market.quote,
    candles: Object.fromEntries(Object.entries(market.candles).map(([tf, bars]) => [
      tf, bars.map(c => [c.at / 1000, c.o, c.h, c.l, c.c])
    ]))
  };

  const out = await post(
    [{type:'text', text:JSON.stringify(input)}],
    'claude-opus-5-6',
    0,
    SYSTEM + '\n\n' + SCHEMA,
    WEBSITE_AI_MAX_TOKENS,
    {
      adaptive: true,
      market,
      requestId: opts.requestId
    }
  );

  let fresh;
  try {
    fresh = await loadAdaptiveQuote();
  } catch (error) {
    throw aiError(error.code || 'MARKET_DATA_UNAVAILABLE', true);
  }

  const review = require('./ai-adaptive').validateContext(
    out.sig, {...market, quote:fresh}
  );

  if (!review.valid) {
    console.log('[website-ai-validation]', JSON.stringify({
      requestId: opts.requestId, validationStage: 'post_response_quote', reason: review.reason
    }));
    throw aiError('AI_INVALID_RESPONSE', true);
  }

  return {
    at: market.at,
    symbol,
    price: fresh.bid,
    model: out.model || 'claude-opus-5-6',
    usage: out.usage || null,
    source: 'MT5 Adaptive Analysis',
    signal: out.sig
  };
}

module.exports.analyzeAdaptive = analyzeAdaptive;
module.exports.loadAdaptiveMarket = loadAdaptiveMarket;

async function loadBtcMarket() {
  const btc = require('./btc-market');
  try {
    const frames = Object.entries(btc.frames);
    const series = await Promise.all(frames.map(([tf]) => btc.candles(tf)));
    const quote = await btc.quote();
    const at = Date.now();
    if (!require('./btc-analysis').validQuote(quote, at))
      throw aiError('MARKET_DATA_STALE');
    const candles = Object.fromEntries(frames.map(([tf, [, span]], index) => {
      const closed = series[index].filter(c => c.t * 1000 + span <= at).slice(-120);
      if (closed.length < 80 || closed.at(-1).t * 1000 + span !== Math.floor(at / span) * span)
        throw aiError('MARKET_DATA_STALE');
      return [tf, closed.map(c => ({at:c.t * 1000, o:c.o, h:c.h, l:c.l, c:c.c}))];
    }));
    return { symbol:btc.SYMBOL, at, quote, candles };
  } catch (error) {
    throw error.code ? error : aiError('MARKET_DATA_UNAVAILABLE');
  }
}

async function analyzeBtc({ requestId } = {}) {
  if (!KEY) throw aiError('ANALYSIS_UNAVAILABLE');
  const market = await loadBtcMarket();
  const { SYSTEM } = require('./ai-knowledge');
  const { BTC_SCHEMA, validQuote, validateBtcSignal } = require('./btc-analysis');
  const input = {
    symbol: market.symbol,
    snapshot_at: new Date(market.at).toISOString(),
    quote: { bid:market.quote.bid, ask:market.quote.ask, at:market.quote.at },
    candles: Object.fromEntries(Object.entries(market.candles).map(([tf, bars]) => [
      tf, bars.map(c => [c.at / 1000, c.o, c.h, c.l, c.c])
    ]))
  };
  const system = SYSTEM.replace('XAUUSD', 'BTCUSDT Binance Spot') +
    '\nBTCUSDT trades continuously. Prices are in USDT with two decimal places.\n\n' + BTC_SCHEMA;
  const model = process.env.WEBSITE_AI_ADAPTIVE === '1' ? 'claude-opus-5-6' : WEBSITE_MODEL;
  if (![MODEL, 'claude-opus-5-5', 'claude-opus-5-6'].includes(model)) throw aiError('ANALYSIS_UNAVAILABLE');
  const response = await post([{ type:'text', text:JSON.stringify(input) }], model, 0, system,
    WEBSITE_AI_MAX_TOKENS, { btc:true, market, requestId });
  let quote;
  try { quote = await require('./btc-market').quote(); }
  catch (_) { throw aiError('MARKET_DATA_UNAVAILABLE', true); }
  if (!validQuote(quote, Date.now())) throw aiError('MARKET_DATA_STALE', true);
  const review = validateBtcSignal(response.sig, { ...market, quote });
  if (!review) throw aiError('AI_INVALID_RESPONSE', true);
  return { at:market.at, symbol:market.symbol, price:quote.bid, model:response.model || model,
    usage:response.usage || null, source:'Binance Spot BTC Market Analysis', signal:review.signal };
}

module.exports.loadBtcMarket = loadBtcMarket;
module.exports.analyzeBtc = analyzeBtc;
