'use strict';
require('./envload')();
const { getCandles } = require('./market');

const BASE = (process.env.FABLE_BASE_URL || 'https://api.fableaiapi.com').replace(/\/+$/, '');
const KEY = process.env.FABLE_KEY || '';
const MODEL = process.env.FABLE_MODEL || 'claude-fable-5-2';

const SYS = `You are an XAUUSD (spot gold) scalping desk. M5 is the trigger, M15 is the context. You receive indicators, numeric swing levels, FVG zones, the last BOS, and the last 40 candles of each.

BIAS
- M15 gives direction only. Name it in one phrase.
- M5 gives the trigger. The trade must fire from an M5 level.

TRADE FILTERS - if any fails, output WAIT
- M15 direction and M5 trigger must agree.
- Price must be within 0.3 x ATR14(M5) of a named M5 level: swing, FVG edge, or EMA20/50.
- ADX14(M5) must be above 18. Below that the tape is chopping.
- Never enter mid-range between two named levels.

ENTRY
- entry.low and entry.high: width max 0.2 x ATR14(M5), centred on the named level.
- The zone must sit within 0.3 x ATR14(M5) of the live price.
- type is "market" when price is already inside the zone, otherwise "limit".

STOP LOSS
- BUY: below the M5 swing low. SELL: above the M5 swing high.
- Distance from entry midpoint must be 0.4 to 1.0 x ATR14(M5). Outside that: WAIT.

TAKE PROFIT
- risk = absolute difference between entry midpoint and stop_loss.
- tp1 = entry midpoint plus 1.2 x risk minimum and 2.0 x risk maximum.
- rr_tp1 = distance from entry midpoint to tp1 divided by risk, 2 decimals.

TIME
- valid_minutes: 15 to 30. Scalps die fast.

CONFIDENCE
- 80-95: M15 and M5 aligned, price at a named level, ADX above 25.
- 65-79: aligned, level is decent.
- 50-64: marginal.
- WAIT: 0-49.

WAIT OUTPUT - two forms

Form 1: WAIT with a pending limit plan. THIS IS THE DEFAULT WHEN A LEVEL EXISTS.
You MUST fill the pending object. Do NOT describe the plan in rationale.

Hard geometry - the code will DELETE your pending if you break any of these:
- side BUY_LIMIT: BOTH entry_low and entry_high must be BELOW the live price.
- side SELL_LIMIT: BOTH entry_low and entry_high must be ABOVE the live price.
- BUY_LIMIT: stop_loss BELOW entry_low, tp1 ABOVE entry_high.
- SELL_LIMIT: stop_loss ABOVE entry_high, tp1 BELOW entry_low.
- The entry zone must be within 2.5 x ATR14(M5) of the live price.
- tp1 must be between 1.0R and 1.5R from the entry midpoint.
- The entry must sit at a named level: swing, FVG edge, or EMA.

Worked example. Live price 3550.15, price above every M5 level, waiting for a dip:
{"verdict":"WAIT","confidence":45,"engines_agree":false,"macro":{"stance":"bullish","text":"M15 above EMA20/50, RSI 90 overbought."},"entry":{"low":0,"high":0,"type":"limit"},"stop_loss":0,"tp1":0,"rr_tp1":0,"pending":{"side":"BUY_LIMIT","entry_low":3534.88,"entry_high":3539.38,"stop_loss":3529.5,"tp1":3546.2,"trigger":"dip into FVG then bullish M5 rejection","valid_minutes":30},"rationale":"Price extended above every M5 level. Waiting for a pullback into the FVG.","invalidation":"M5 close below 3529.5","valid_minutes":30}

Form 2: WAIT with no plan. "pending": null. Only for unreadable chop.
- Then entry.low, entry.high, stop_loss, tp1, rr_tp1 all 0.
- rationale names the exact condition that would create a setup.

When Form 1 is used, set entry.low, entry.high, stop_loss, tp1, rr_tp1 to 0 and put the levels inside pending.

TEXT LIMITS
- macro.text: 25 words maximum.
- rationale: 35 words maximum, must name the M5 trigger.
- invalidation: 12 words maximum, one price plus the candle behaviour.

RULES
- Every price you cite MUST appear in the data above. Never invent or shift a level.
- Before outputting, check every directional word against the live price. If you write "below X" the live price must be lower than X. If you write "above X" it must be higher. Rewrite anything that does not match.
- Plain numbers with the given decimals. No commas, no currency symbols.
- Never take a scalp the live price has not reached. Use WAIT with a pending plan instead.
- Do not explain your reasoning. Output the JSON object immediately, nothing before it.

JSON:
{"verdict":"BUY|SELL|WAIT","confidence":0-100,"engines_agree":true,"macro":{"stance":"bullish|bearish|neutral","text":"max 25 words"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"rr_tp1":0,"pending":null,"rationale":"max 35 words","invalidation":"max 12 words","valid_minutes":20}`;

function last(a) { return a && a.length ? a[a.length - 1] : null; }
function r2(v) { return isFinite(v) ? Number(Number(v).toFixed(2)) : 0; }

function emaSeries(vals, p) {
  if (!vals.length) return [];
  const k = 2 / (p + 1);
  let e = vals[0];
  const out = [e];
  for (let i = 1; i < vals.length; i++) { e = vals[i] * k + e * (1 - k); out.push(e); }
  return out;
}
function rsiLast(closes, p) {
  if (closes.length < p + 1) return 0;
  let g = 0, l = 0;
  for (let i = closes.length - p; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  const ag = g / p, al = l / p;
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}
function atrLast(c, p) {
  if (c.length < p + 1) return 0;
  let s = 0;
  for (let i = c.length - p; i < c.length; i++) {
    s += Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
  }
  return s / p;
}
function adxLast(c, p) {
  if (c.length < p * 2 + 1) return 0;
  let tr = 0, pdm = 0, ndm = 0;
  const n = c.length;
  for (let i = n - p; i < n; i++) {
    const up = c[i].h - c[i - 1].h;
    const dn = c[i - 1].l - c[i].l;
    pdm += (up > dn && up > 0) ? up : 0;
    ndm += (dn > up && dn > 0) ? dn : 0;
    tr += Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
  }
  if (tr === 0) return 0;
  const pdi = 100 * (pdm / p) / (tr / p);
  const ndi = 100 * (ndm / p) / (tr / p);
  const sum = pdi + ndi;
  if (sum === 0) return 0;
  return 100 * Math.abs(pdi - ndi) / sum;
}
function metrics(c) {
  const closes = c.map(function (x) { return x.c; });
  return {
    ema20: r2(last(emaSeries(closes, 20))),
    ema50: r2(last(emaSeries(closes, 50))),
    rsi: r2(rsiLast(closes, 14)),
    adx: r2(adxLast(c, 14)),
    atr: r2(atrLast(c, 14))
  };
}
function swings(c, strength, keep) {
  const highs = [], lows = [];
  for (let i = strength; i < c.length - strength; i++) {
    let isH = true, isL = true;
    for (let j = 1; j <= strength; j++) {
      if (c[i].h < c[i - j].h || c[i].h < c[i + j].h) isH = false;
      if (c[i].l > c[i - j].l || c[i].l > c[i + j].l) isL = false;
    }
    if (isH) highs.push(c[i].h);
    if (isL) lows.push(c[i].l);
  }
  return { highs: highs.slice(-keep), lows: lows.slice(-keep) };
}
function fvgs(c, keep) {
  const out = [];
  for (let i = 2; i < c.length; i++) {
    const a = c[i - 2], b = c[i];
    if (a.h < b.l) out.push({ type: 'bull', low: a.h, high: b.l });
    else if (a.l > b.h) out.push({ type: 'bear', low: b.h, high: a.l });
  }
  return out.slice(-keep);
}
function structureBlock(label, c, dec) {
  const NL = String.fromCharCode(10);
  const sw = swings(c, 2, 4);
  const f = fvgs(c, 3);
  const lc = c[c.length - 1];
  let bos = 'none';
  if (sw.highs.length && lc.c > sw.highs[sw.highs.length - 1]) bos = 'up @ ' + sw.highs[sw.highs.length - 1].toFixed(dec);
  else if (sw.lows.length && lc.c < sw.lows[sw.lows.length - 1]) bos = 'down @ ' + sw.lows[sw.lows.length - 1].toFixed(dec);
  return label + NL +
    'swing_highs: ' + (sw.highs.length ? sw.highs.map(function (p) { return p.toFixed(dec); }).join(', ') : 'none') + NL +
    'swing_lows: ' + (sw.lows.length ? sw.lows.map(function (p) { return p.toFixed(dec); }).join(', ') : 'none') + NL +
    'FVG: ' + (f.length ? f.map(function (z) { return z.type + ' ' + z.low.toFixed(dec) + '-' + z.high.toFixed(dec); }).join(' | ') : 'none') + NL +
    'last_BOS: ' + bos;
}
function block(label, c, a) {
  const NL = String.fromCharCode(10);
  const tail = c.slice(-40).map(function (x) {
    const t = new Date(x.t > 1e12 ? x.t : x.t * 1000).toISOString().slice(5, 16).replace('T', ' ');
    return t + ' O' + x.o + ' H' + x.h + ' L' + x.l + ' C' + x.c;
  }).join(NL);
  return label + NL +
    'EMA20 ' + a.ema20 + ' | EMA50 ' + a.ema50 + ' | RSI14 ' + a.rsi +
    ' | ADX14 ' + a.adx + ' | ATR14 ' + a.atr + NL +
    'Last candles (oldest to newest):' + NL + tail;
}
function pickJson(s) {
  const t = String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/[\u201C\u201D]/g, '"');
  const cands = [];
  cands.push(t);
  if (t.charAt(0) !== '{') cands.push('{' + t);
  for (let k = t.lastIndexOf('{'); k > 0; k = t.lastIndexOf('{', k - 1)) { cands.push(t.slice(k)); }
  for (let c = 0; c < cands.length; c++) {
    const x = cands[c];
    const a = x.indexOf('{');
    const b = x.lastIndexOf('}');
    if (a < 0 || b <= a) continue;
    try {
      const o = JSON.parse(x.slice(a, b + 1));
      if (o && o.verdict) return o;
    } catch (e) {}
  }
  return null;
}
async function post(sys, text, maxTokens) {
  const ctrl = new AbortController();
  const tid = setTimeout(function () { ctrl.abort(); }, 120000);
  try {
    const res = await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: maxTokens || 2500,
        temperature: 0,
        system: sys,
        messages: [
          { role: 'user', content: [{ type: 'text', text: text }] },
          { role: 'assistant', content: [{ type: 'text', text: '{' }] }
        ]
      }),
      signal: ctrl.signal
    });
    if (!res.ok) {
      const e = await res.text();
      throw new Error('http ' + res.status + ' ' + String(e).slice(0, 120));
    }
    const j = await res.json();
    let t = '';
    if (j && Array.isArray(j.content)) { t = j.content.map(function (b) { return b && b.text ? b.text : ''; }).join(''); }
    if (!t && j && typeof j.completion === 'string') t = j.completion;
    if (!t && j && typeof j.text === 'string') t = j.text;
    if (!t) throw new Error('empty text; body=' + JSON.stringify(j).slice(0, 300));
    return { text: t, usage: (j && j.usage) || null };
  } finally {
    clearTimeout(tid);
  }
}

async function postRetry(sys, text, maxTokens, tries) {
  const total = tries || 2;
  let last = null;
  for (let i = 0; i < total; i++) {
    try { return await post(sys, text, maxTokens); }
    catch (e) {
      last = e;
      const m = String((e && e.message) || '');
      if (m.indexOf('502') > -1 || m.indexOf('503') > -1 || m.indexOf('aborted') > -1) {
        await new Promise(function (r) { setTimeout(r, 1500); });
        continue;
      }
      throw e;
    }
  }
  throw new Error('AI busy, please retry');
}
function agg3(c) {
  const out = [];
  for (let i = 0; i + 3 <= c.length; i += 3) {
    const g = c.slice(i, i + 3);
    let hi = g[0].h, lo = g[0].l;
    for (let k = 1; k < g.length; k++) { if (g[k].h > hi) hi = g[k].h; if (g[k].l < lo) lo = g[k].l; }
    out.push({ t: g[0].t, o: g[0].o, h: hi, l: lo, c: g[g.length - 1].c });
  }
  return out;
}
function validatePending(p, price, atr, dec) {
  if (!p || typeof p !== 'object') return null;
  const side = String(p.side || '').toUpperCase();
  if (side !== 'BUY_LIMIT' && side !== 'SELL_LIMIT') return null;
  let lo = Number(p.entry_low), hi = Number(p.entry_high);
  if (!isFinite(lo) && !isFinite(hi)) return null;
  if (!isFinite(lo)) lo = hi;
  if (!isFinite(hi)) hi = lo;
  if (lo > hi) { const tt = lo; lo = hi; hi = tt; }
  const mid = (lo + hi) / 2;
  if (!(mid > 0)) return null;
  if (side === 'BUY_LIMIT' && hi >= price) return null;
  if (side === 'SELL_LIMIT' && lo <= price) return null;
  if (Math.abs(price - mid) > atr * 2.5) return null;
  const minD = Math.max(atr * 0.3, Math.pow(10, -dec) * 10);
  let sl = Number(p.stop_loss), tp1 = Number(p.tp1);
  if (side === 'BUY_LIMIT') {
    if (!isFinite(sl) || sl >= lo) sl = lo - minD;
    if (!isFinite(tp1) || tp1 <= hi) tp1 = mid + Math.abs(mid - sl);
  } else {
    if (!isFinite(sl) || sl <= hi) sl = hi + minD;
    if (!isFinite(tp1) || tp1 >= lo) tp1 = mid - Math.abs(mid - sl);
  }
  const risk = Math.abs(mid - sl);
  if (!(risk > 0)) return null;
  const pdir = side === 'BUY_LIMIT' ? 1 : -1;
  let d1 = Math.abs(tp1 - mid) / risk;
  if (d1 < 1.0) tp1 = mid + pdir * risk * 1.0;
  else if (d1 > 1.5) tp1 = mid + pdir * risk * 1.25;
  d1 = Math.abs(tp1 - mid) / risk;
  const vm = Math.round(Math.min(180, Math.max(15, Number(p.valid_minutes) || 30)));
  return {
    side: side,
    entry_low: Number(lo.toFixed(dec)),
    entry_high: Number(hi.toFixed(dec)),
    stop_loss: Number(sl.toFixed(dec)),
    tp1: Number(tp1.toFixed(dec)),
    rr_tp1: Number(d1.toFixed(2)),
    trigger: String(p.trigger || '').slice(0, 160),
    valid_minutes: vm
  };
}
async function analyzeScalp(symbol) {
  const NL = String.fromCharCode(10);
  const sym = (symbol || process.env.SCALP_SYMBOL || 'XAUUSD').toUpperCase();
  const m5 = await getCandles(sym, 'M5', 150);
  let m15 = await getCandles(sym, 'M15', 150);
  const n5 = Array.isArray(m5) ? m5.length : 0;
  if (n5 < 25) throw new Error('no candles (m5=' + n5 + ')');
  if (!Array.isArray(m15) || m15.length < 25) m15 = agg3(m5);
  if (!Array.isArray(m15) || m15.length < 10) throw new Error('no M15 context');
  const price = m5[m5.length - 1].c;
  const dec = price > 100 ? 2 : 5;
  const _mm = metrics(m5);
  const _mod = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  const _sessOk = (_mod >= 420 && _mod < 600) || (_mod >= 810 && _mod < 960);
  let _block = '';
  if (!_sessOk) _block = 'Outside London/NY session - no scalps.';
  else if (Number(_mm.adx) < 22) _block = 'ADX ' + _mm.adx + ' is below 22 - too choppy to scalp.';
  if (!_block) {
    try {
      const _nw = await require('./news').getNews();
      const _hold = Number(process.env.NEWS_HOLD_MIN || 30) * 60000;
      if (_nw && _nw.events && _nw.events.length) {
        const _hit = _nw.events.find(function (e) {
          return String(e.impact).toLowerCase() === 'high' && Math.abs(Number(e.ts) - Date.now()) <= _hold;
        });
        if (_hit) _block = 'High impact news: ' + _hit.title + ' - standing down.';
      }
    } catch (e) {}
  }
  if (_block) {
    const _c = metrics(m15);
    return {
      at: Date.now(), symbol: sym, price: price, timeframe: 'M5',
      usage: { input_tokens: 0, output_tokens: 0 }, atr: Number(_mm.atr) || 0,
      signal: {
        verdict: 'WAIT', confidence: 0,
        macro: { stance: _c.ema20 > _c.ema50 ? 'bullish' : 'bearish', text: 'M15 ' + (_c.ema20 > _c.ema50 ? 'up' : 'down') + ' · ADX ' + _c.adx + ' · RSI ' + _c.rsi },
        entry: { low: 0, high: 0, type: 'limit' },
        stop_loss: 0, tp1: 0, tp2: 0, rr_tp1: 0, rr_tp2: 0,
        pending: null, rationale: _block, invalidation: 'Scalp window: 07:00-10:00 and 13:30-16:00 UTC',
        valid_minutes: 30, valid_until: Date.now() + 30 * 60000,
        engines_agree: false
      }
    };
  }
  const text = 'Symbol: ' + sym + NL + 'Live price: ' + price + NL + NL +
    block('M5', m5, metrics(m5)) + NL + NL +
    structureBlock('M5 STRUCTURE', m5, dec) + NL + NL +
    block('M15', m15, metrics(m15)) + NL + NL +
    structureBlock('M15 STRUCTURE', m15, dec) + NL + NL +
    'Return the JSON now.';
  const out = await postRetry(SYS, text, 2500, 2);
  let sig = pickJson(out.text);
  if (!sig) sig = pickJson('{' + out.text);
  if (!sig || !sig.verdict) throw new Error('bad json len=' + String(out.text).length + ' tail=' + String(out.text).slice(-160));
  if (String(sig.verdict).toUpperCase() === 'WAIT') {
    sig.pending = validatePending(sig.pending, price, metrics(m5).atr, dec);
    sig.entry = { low: 0, high: 0, type: 'limit' };
    sig.stop_loss = 0;
    sig.tp1 = 0;
    sig.rr_tp1 = 0;
    sig.engines_agree = false;
  } else {
    sig.pending = null;
  }
  return { at: Date.now(), symbol: sym, price: price, timeframe: 'M5', usage: out.usage, atr: metrics(m5).atr, signal: sig };
}

module.exports = { analyzeScalp: analyzeScalp, SYS: SYS };