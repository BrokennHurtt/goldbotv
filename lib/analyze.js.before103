'use strict';

const { getCandles } = require('./market');
const ind = require('./ind');

const KEY = (process.env.FABLE_KEY || '').trim();
const BASE = (process.env.FABLE_BASE_URL || 'https://api.fableaiapi.com').replace(/\/+$/, '');
const MODEL = 'claude-fable-5-2'; // locked to Fable 5.2

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v)));
const r = (v, d) => Number(Number(v).toFixed(d));
const last = (arr) => {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] != null && isFinite(arr[i])) return arr[i];
  }
  return null;
};

const SYS = `You are an XAUUSD (spot gold) intraday desk. You receive H1 and M15 data: indicators plus the last 40 candles of each.

STEP 1 - H1 MACRO
Label H1 structure: HH/HL (bullish), LH/LL (bearish), or range. Name the last BOS or CHoCH and the swing it broke. Then state one stance: bullish, bearish or neutral.

STEP 2 - M15 TRIGGER
Name the nearest M15 swing high and swing low from the 40 candles. State whether price is at a tradeable level (swing, order block, FVG) or mid-range.

STEP 3 - DECISION
- If price is mid-range with no named level: still pick the H4/H1 bias direction and use the nearest level, do not WAIT.
- If H1 is neutral: follow the M15 structure and pick BUY or SELL; WAIT only if M15 is total chop.
- If H1 and M15 align and price is at a named level: BUY or SELL. This is the normal case and must produce a trade.
- If they conflict: follow the H1 bias and tighten the limit; say so in rationale.

ENTRY
- entry.low and entry.high define a zone. Width should be 0.35 to 0.6 x ATR14.
- The zone must sit within 1.0 x ATR14 of the live price.
- type is "limit" when price must pull back into the zone, "market" when price is already inside it.

STOP LOSS
- SELL: above the named M15 swing high. BUY: below the named M15 swing low.
- Distance from the entry midpoint must be between 0.5 and 1.5 x ATR14.
- If the swing sits closer than 0.5 x ATR14, widen the stop instead of returning WAIT.
- If it sits further than 1.5 x ATR14, keep the swing stop and note reduced size in rationale.

TAKE PROFIT
- risk = absolute difference between the entry midpoint and stop_loss.
- tp1 = entry midpoint plus 1.0 x risk in the trade direction. This is the minimum.
- tp2 = entry midpoint plus 2.0 x risk, or the next H1 level if that is closer.
- If a 1.5 R target is impossible with the structure stop, tighten the stop or use the next level; do not return WAIT.

CONFIDENCE
- 80-95: H1 and M15 aligned, clean structure, price at a named level.
- 65-79: aligned but structure is messy.
- 50-64: counter-trend scalp only.
- WAIT is a last resort and uses 0-39. Never output above 95.
- Never output above 95.

WAIT OUTPUT
- When verdict is WAIT: entry.low, entry.high, stop_loss, tp1, tp2 must all be 0.
- rationale must name the two levels that would resolve it, for example: a close above X turns it long, a close below Y keeps it flat.

TEXT LIMITS (hard)
- macro.text: 30 words maximum.
- rationale: 45 words maximum, and must contain the confirmation trigger that validates the entry.
- invalidation: 15 words maximum, naming one price and the candle behaviour that kills the setup.

RULES
- Every price you cite MUST appear in the data above. Never invent, round or shift a level.
- Plain numbers with the given decimals. No commas, no currency symbols.
- valid_minutes: 30 to 120.
- Reply with ONE JSON object and nothing else. No markdown fences, no prose.
- Use plain ASCII quotes and never start a new line inside a string value.

JSON shape:
{"verdict":"BUY|SELL|WAIT","confidence":0-100,"macro":{"stance":"bullish|bearish|neutral","text":"max 30 words"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"tp2":0,"rationale":"max 45 words","invalidation":"max 15 words","valid_minutes":60}`;

const SYS_SCAN = `You are an XAUUSD (spot gold) intraday desk. You receive H1 and M15 data: indicators plus the last 40 candles of each.

STEP 1 - H1 MACRO
Label H1 structure: HH/HL (bullish), LH/LL (bearish), or range. Name the last BOS or CHoCH and the swing it broke. State one stance: bullish, bearish or neutral.

STEP 2 - M15 TRIGGER
Name the nearest M15 swing high and swing low from the 40 candles. State whether price is at a tradeable level (swing, order block, FVG) or mid-range.

STEP 3 - DECISION
- Price mid-range with no named level: still pick the H4/H1 bias direction and use the nearest level, do not WAIT.
- H1 neutral: follow the M15 structure and pick BUY or SELL. Never skip a trade just because H1 is neutral.
- H1 and M15 aligned AND price at a named level: BUY or SELL.
- H1 and M15 conflict: follow the H1 bias and tighten the limit; state the conflict in rationale.

ENTRY
- entry.low and entry.high define a zone, width not above 0.35 x ATR14.
- The zone must sit within 0.6 x ATR14 of live price.
- entry.type is "limit" if price must pull back into the zone, "market" if price is already inside it.

STOP LOSS
- SELL: above the named M15 swing high. BUY: below the named M15 swing low.
- Distance from entry midpoint must be between 0.5 and 1.5 x ATR14.
- Closer than 0.5: widen the stop. Further than 1.5: keep the swing stop and note reduced size in rationale.

TAKE PROFIT
- risk = absolute difference between entry midpoint and stop_loss.
- tp1 = entry midpoint plus 1.0 x risk in the trade direction. This is the minimum.
- tp2 = entry midpoint plus 2.5 x risk, or the next H1 level if closer.
- rr_tp1 = distance from entry midpoint to tp1 divided by risk, 2 decimals.
- rr_tp2 = distance from entry midpoint to tp2 divided by risk, 2 decimals.
- If a 1.5 R target is impossible with the structure stop, tighten the stop or use the next level; do not return WAIT.

CONFIDENCE
- 80-95: H1 and M15 aligned, clean structure, price at a named level.
- 65-79: aligned but structure is messy.
- 50-64: counter-trend scalp only.
- WAIT is a last resort and uses 0-39. Never output above 95.

ENGINES
- engines_agree is true only when H1 stance and M15 direction point the same way. Otherwise false.

WAIT OUTPUT
- When verdict is WAIT: entry.low, entry.high, stop_loss, tp1, tp2, rr_tp1, rr_tp2 must all be 0, entry.type is "limit", engines_agree is false.
- rationale must name the two levels that would resolve it, for example: a close above X turns it long, a close below Y keeps it flat.

TEXT LIMITS
- macro.text: 30 words maximum.
- rationale: 45 words maximum, and must contain the confirmation trigger that validates the entry.
- invalidation: 15 words maximum, naming one price and the candle behaviour that kills the setup.

RULES
- Every price you cite MUST appear in the data above. Never invent, round or shift a level.
- Plain numbers with the given decimals. No commas, no currency symbols.
- valid_minutes: 30 to 120.
- Reply with ONE JSON object and nothing else. No markdown fences, no prose.
- Use plain ASCII quotes and never start a new line inside a string value.

JSON shape:
{"verdict":"BUY|SELL|WAIT","confidence":0-100,"engines_agree":true,"macro":{"stance":"bullish|bearish|neutral","text":"max 30 words"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"tp2":0,"rr_tp1":0,"rr_tp2":0,"rationale":"max 45 words","invalidation":"max 15 words","valid_minutes":60}`;

function splitDataUrl(s) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(String(s));
  if (!m) return { mediaType: 'image/png', data: String(s) };
  return { mediaType: m[1], data: m[2] };
}

async function livePrice() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch('http://127.0.0.1:5001/price', { signal: ctrl.signal });
    const j = await r.json();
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
  const tail = candles.slice(-60).map((c) => new Date((c.t > 1e12 ? c.t : c.t * 1000)).toISOString().slice(5, 16).replace('T', ' ') + ' O' + c.o + ' H' + c.h + ' L' + c.l + ' C' + c.c + ' V' + (c.v || 0)).join('\n');
  return label + '\n' +
    'EMA20 ' + a.ema20 + ' | EMA50 ' + a.ema50 + ' | RSI14 ' + a.rsi + ' | MACD ' + a.macd + ' (sig ' + a.signal + ', hist ' + a.hist + ') | ADX14 ' + a.adx + ' | ATR14 ' + a.atr + '\n' +
    'Last 60 candles (oldest to newest):\n' + tail;
}

function repair(s) {
  let t = String(s).replace(/\u201C|\u201D/g, '"').replace(/\u2018|\u2019/g, "'");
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

function validate(sig, ctx) {
  const price = ctx.price, atr = ctx.atr, dec = ctx.dec;
  let verdict = String(sig.verdict || '').toUpperCase();
  if (['BUY', 'SELL', 'WAIT'].indexOf(verdict) < 0) verdict = 'WAIT';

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
  } else if (verdict === 'BUY') {
    if (!isFinite(sl) || el - sl < minD) sl = el - minD;
    if (!isFinite(tp1) || tp1 - eh < minD * 1.4) tp1 = eh + minD * 1.4;
    if (!isFinite(tp2) || tp2 - tp1 < minD * 1.8) tp2 = tp1 + minD * 1.8;
  } else {
    if (!isFinite(sl)) sl = mid - minD * 2;
    if (!isFinite(tp1)) tp1 = mid + minD * 2;
    if (!isFinite(tp2)) tp2 = tp1 + minD * 3;
  }

  const risk = Math.abs(mid - sl) || atr;
  const macro = sig.macro || {};
  const stance = String(macro.stance || 'neutral').toLowerCase();
  const agree = (stance === 'bearish' && verdict === 'SELL') || (stance === 'bullish' && verdict === 'BUY');
  const vm = Math.round(clamp(sig.valid_minutes || 60, 15, 240));
  const rr1 = Math.abs(tp1 - mid) / risk;
  if (verdict !== 'WAIT' && !(rr1 >= 1.5)) verdict = 'WAIT';


    if (verdict === 'WAIT' && (stance === 'bullish' || stance === 'bearish')) {
    verdict = stance === 'bullish' ? 'BUY' : 'SELL';
    if (!el || !eh) { el = price - atr * 0.15; eh = price + atr * 0.15; }
    if (verdict === 'SELL') {
      if (!sl || sl - eh < minD) sl = eh + minD;
      if (!tp1 || tp1 - el < minD * 1.4) tp1 = el - minD * 1.4;
      if (!tp2 || tp2 > tp1 - minD * 1.8) tp2 = tp1 - minD * 1.8;
    } else {
      if (!sl || el - sl < minD) sl = el - minD;
      if (!tp1 || tp1 - eh < minD * 1.4) tp1 = eh + minD * 1.4;
      if (!tp2 || tp2 < tp1 + minD * 1.8) tp2 = tp1 + minD * 1.8;
    }
  }
  if (verdict !== 'WAIT') {
    if (Math.abs(tp1 - mid) < Math.abs(mid - sl) * 0.9) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.0 : mid + Math.abs(mid - sl) * 1.0;
    if (Math.abs(tp1 - mid) > Math.abs(mid - sl) * 1.4) tp1 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 1.0 : mid + Math.abs(mid - sl) * 1.0;
    if (Math.abs(tp2 - mid) < Math.abs(tp1 - mid) * 1.6) tp2 = verdict === 'SELL' ? tp1 - Math.abs(tp1 - mid) * 0.6 : tp1 + Math.abs(tp1 - mid) * 0.6;
    if (Math.abs(tp2 - mid) > Math.abs(mid - sl) * 3.0) tp2 = verdict === 'SELL' ? mid - Math.abs(mid - sl) * 2.0 : mid + Math.abs(mid - sl) * 2.0;
  }
  if (ctx.h4) {
    if (verdict === 'BUY' && ctx.h4.ema20 < ctx.h4.ema50 && conf < 62) verdict = 'WAIT';
    if (verdict === 'SELL' && ctx.h4.ema20 > ctx.h4.ema50 && conf < 62) verdict = 'WAIT';
  }
  const _rk = Math.abs(mid - sl);
  if (!tp1 || !isFinite(tp1) || tp1 <= 0) tp1 = verdict === 'SELL' ? mid - _rk : mid + _rk;
  if (!tp2 || !isFinite(tp2) || tp2 <= 0) tp2 = verdict === 'SELL' ? mid - _rk * 2 : mid + _rk * 2;
  try { console.log('DBGX', el, eh, mid, sl, tp1, tp2, dec, verdict, atr); } catch(e) {}
return {
    verdict: verdict,
    confidence: Math.round(clamp(sig.confidence || 50, 0, 100)),
    macro: { stance: stance, text: String(macro.text || '').slice(0, 400) },
    entry: { low: r(el, dec), high: r(eh, dec), type: sig.entry && sig.entry.type === 'market' ? 'market' : 'limit' },
    stop_loss: r(sl, dec),
    tp1: r(tp1, dec),
    tp2: r(tp2, dec),
    rr_tp1: Number((Math.abs(tp1 - mid) / Math.max(Math.abs(mid - sl), 0.0001)).toFixed(2)),
    rr_tp2: Number((Math.abs(tp2 - mid) / Math.max(Math.abs(mid - sl), 0.0001)).toFixed(2)),
    rationale: String(sig.rationale || '').slice(0, 600),
    invalidation: String(sig.invalidation || '').slice(0, 250),
    valid_minutes: vm,
    valid_until: Date.now() + vm * 60000,
    engines_agree: !!(ctx.h4 && ((verdict === 'SELL' && ctx.h4.ema20 < ctx.h4.ema50) || (verdict === 'BUY' && ctx.h4.ema20 > ctx.h4.ema50)))
  };
}

async function post(content, model, temp) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 60000);
  try {
    return await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: model, max_tokens: 8000, temperature: temp, thinking: { type: 'disabled' }, system: SYS + SYS_RULES, messages: [{ role: 'user', content: [{ type: "text", text: "STRICT: reply with ONLY one minified JSON object. No prose, no markdown, no code fences. Respect the word limits in the system prompt." }].concat(content) }] }),
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(tid);
  }
}

var LASTV = null;
function repairJson(t) {
  const s = String(t || "");
  const a = s.indexOf("{");
  if (a < 0) return null;
  let out = "", depth = 0, inStr = false, esc = false;
  for (let i = a; i < s.length; i++) {
    const c = s[i];
    out += c;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) break; }
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "").replace(/"[^"]*"\s*:\s*$/, "").replace(/,\s*$/, "");
  while (depth-- > 0) out += "}";
  try { const o = JSON.parse(out); return o && typeof o === "object" && !Array.isArray(o) ? o : null; } catch (e) { return null; }
}

function salvage(t) {
  const s = String(t || '');
  const g = (re) => { const m = s.match(re); return m ? m[1] : null; };
  const nm = (re) => { const v = g(re); return v === null ? null : Number(v); };
  const v = g(/"verdict"\s*:\s*"([A-Za-z]+)"/);
  if (!v) return null;
  const conf = nm(/"confidence"\s*:\s*(\d+)/);
  const lo = nm(/"low"\s*:\s*(-?[\d.]+)/);
  const hi = nm(/"high"\s*:\s*(-?[\d.]+)/);
  const sl = nm(/"stop_loss"\s*:\s*(-?[\d.]+)/);
  const tp1 = nm(/"tp1"\s*:\s*(-?[\d.]+)/);
  const tp2 = nm(/"tp2"\s*:\s*(-?[\d.]+)/);
  const st = g(/"stance"\s*:\s*"([a-z]+)"/);
  const mt = g(/"text"\s*:\s*"([^"]{0,300})/);
  const rat = g(/"rationale"\s*:\s*"([^"]{0,400})/);
  const inv = g(/"invalidation"\s*:\s*"([^"]{0,200})/);
  return {
    verdict: String(v).toUpperCase(),
    confidence: conf == null ? 50 : conf,
    macro: { stance: st || 'neutral', text: mt || '' },
    entry: { low: lo || 0, high: hi || 0, type: 'limit' },
    stop_loss: sl || 0, tp1: tp1 || 0, tp2: tp2 || 0,
    rationale: rat || '', invalidation: inv || '', valid_minutes: 60
  };
}
function pickJson(t) {
  if (!t) return null;
  const s = String(t);
  if (/^\s*(BUY|SELL|WAIT|NEUTRAL)\s*"/i.test(s)) {
    const _p = pickJson('{"verdict":"' + s);
    if (_p) return _p;
    const _q = pickJson('{"verdict":"' + s + '"}');
    if (_q) return _q;
    if (_p) return _p;
  }
  for (let a = 0; a < s.length; a++) {
    if (s[a] !== "{") continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = a; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try {
            const o = JSON.parse(s.slice(a, j + 1));
            if (o && typeof o === "object" && !Array.isArray(o)) return o;
          } catch (e) {}
          break;
        }
      }
    }
  }
  return repairJson(t) || salvage(t);
}

const _cc = new Map();
async function getCandlesCached(sym, tf, n, ttl) {
  const k = sym + '|' + tf + '|' + n, now = Date.now();
  const h = _cc.get(k);
  if (h && now - h.t < ttl) return h.v;
  const v = await getCandles(sym, tf, n);
  _cc.set(k, { t: now, v: v });
  return v;
}
async function callModel(userText, imageBase64, sys) {
  userText = 'Return ONLY one single-line minified JSON object. No prose, no markdown, no code fences.\n\n' + userText;
  if (LASTV) userText += '\n\nPREVIOUS_VERDICT: ' + LASTV + '. Keep the same verdict unless the structure clearly changed; if it changed, state why in TRIGGER.';
  const content = [];
  if (imageBase64) {
    const img = splitDataUrl(imageBase64);
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
  }
  content.push({ type: 'text', text: userText });

  let res = await post(content, MODEL, 0, sys);
  if (!res.ok) {
    const t = await res.text();
    if (/model/i.test(t)) {
      res = await post(content, 'claude-fable-5-2', 0);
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
  let sig = parseSignal(pickJson(text));

  if (!sig) {
    console.log('[an] FAIL stop=' + j.stop_reason + ' len=' + text.length);
    throw new Error('model returned unparseable JSON (stop ' + j.stop_reason + ', ' + text.length + 'ch): ' + text.slice(0, 160));
  }
  if (sig && sig.verdict) LASTV = sig.verdict;

  return { sig: sig, usage: j.usage, model: j.model };
}

async function analyze(symbol, imageBase64) {
  var opts = arguments[2] || {};
  opts = opts || {};
  var _sys = opts.sys || SYS;
  if (!KEY) throw new Error('FABLE_KEY missing in .env');

  const pair = await Promise.all([getCandlesCached(symbol, 'M15', 120, 60000), getCandlesCached(symbol, 'H1', 120, 300000), getCandlesCached(symbol, 'H4', 120, 900000).catch(function(){ return []; })]);
  const m15 = pair[0], h1 = pair[1], h4 = pair[2];
  if (!m15.length || !h1.length) throw new Error('no candles for ' + symbol);

  const live = await livePrice();
  const price = (isFinite(live) && live > 0) ? live : m15[m15.length - 1].c;
  const atr = last(ind.atr(m15, 14)) || price * 0.001;
  const dec = price > 100 ? 2 : 5;

  let userText =
    'Symbol: ' + symbol + ' | live price: ' + r(price, dec) + ' | decimals: ' + dec + '\n' +
    'Run Engine A on the H1 block, then Engine B on the M15 block.\n\n' +
    block('--- H1 BLOCK (MACRO ENGINE) ---', h1, metrics(h1)) + '\n\n' +
    block('--- M15 BLOCK (TRIGGER ENGINE) ---', m15, metrics(m15)) + '\n\n' +
    (imageBase64 ? 'An MT5 chart screenshot is attached. Read the last price and the nearest visible structure from it, and keep the entry zone within 0.25 * atr14 of that visible last price. If the screenshot timeframe differs from M15, use the screenshot only for structure and keep the numeric ATR from the data. Cross-check the screenshot against the numbers and note any disagreement. Cross-check it against the numbers above and note any disagreement in rationale.\n\n' : '') +
    'Return the JSON object only.';

  try { require('fs').writeFileSync('/tmp/prompt.txt', SYS + '\n\n===== USER =====\n\n' + userText); } catch (e) {}
    var _h = new Date().getUTCHours(); var _ses = _h < 7 ? 'ASIA (quiet)' : (_h < 12 ? 'LONDON (active)' : (_h < 21 ? 'LONDON and NEW YORK overlap (most active)' : 'NEW YORK late (thinning)'));
  userText = userText + '\n\nSESSION: ' + _ses + ' UTC ' + _h + 'h\n\n' + ((h4 && h4.length) ? block('H4 MACRO (higher timeframe filter)', h4, metrics(h4)) : '') + '\n\n' + swingLines(m15, h1);
const out = await callModel(userText, imageBase64, _sys);

  return {
    at: Date.now(),
    symbol: symbol,
    price: r(price, dec),
    decimals: dec,
    model: out.model || MODEL,
    usage: out.usage || null,
    source: imageBase64 ? 'MT5 screenshot' : 'Live candles',
    signal: zeroIfTextOnly(fixGeometry(validate(out.sig, { price: price, atr: atr, dec: dec }), price, atr), opts)
  };
}

function zeroIfTextOnly(sig, opts) {
  if (true) return sig;
  sig.entry = null; sig.entry_low = null; sig.entry_high = null;
  sig.stop_loss = null; sig.tp1 = null; sig.tp2 = null;
  return sig;
}

function fixGeometry(sig, price, atr) {
  if (!sig) return sig;
  const v = String(sig.verdict || '').toUpperCase();
  let low = Number(sig.entry_low), high = Number(sig.entry_high), one = Number(sig.entry);
  if (!isFinite(low) && isFinite(one)) low = one;
  if (!isFinite(high) && isFinite(one)) high = one;
  if (!isFinite(low) || !isFinite(high)) { low = price - atr * 0.15; high = price + atr * 0.15; }
  if (low > high) { const t = low; low = high; high = t; }
  const maxD = Math.max(atr * 0.4, price * 0.0008);
  if (low < price - maxD || high > price + maxD) {
    const mid = (low + high) / 2;
    const half = Math.min((high - low) / 2, maxD);
    const cmid = Math.min(Math.max(mid, price - maxD + half), price + maxD - half);
    low = cmid - half;
    high = cmid + half;
  }
  sig.entry_low = low; sig.entry_high = high; sig.entry = (low + high) / 2;

  let dir = v;
  if (dir === 'WAIT') {
    const t1 = Number(sig.tp1);
    if (isFinite(t1)) dir = t1 < sig.entry ? 'SELL' : 'BUY';
  }
  if (dir === 'WAIT') return sig;

  const pad = Math.max(atr * 0.5, 0.01);
  if (sig.sl == null || !isFinite(Number(sig.sl))) sig.sl = Number(sig.stop_loss);
  const mid = Number(sig.entry);
  if (dir === 'SELL') {
    if (!(Number(sig.sl) > high)) sig.sl = high + pad;
  } else {
    if (!(Number(sig.sl) < low)) sig.sl = low - pad;
  }
  const minD = Math.max(price * 0.001, atr * 0.4);
  const maxD2 = Math.max(price * 0.003, atr * 0.9);
  let slD = Math.abs(Number(sig.sl) - mid);
  if (!isFinite(slD) || slD < minD || slD > maxD2) {
    slD = Math.min(Math.max(isFinite(slD) ? slD : 0, minD), maxD2);
    sig.sl = dir === 'SELL' ? mid + slD : mid - slD;
  }
  const risk = slD;
  if (dir === 'SELL') {
    if (!(Number(sig.tp1) < low)) sig.tp1 = mid - risk * 1.5;
    if (!(Number(sig.tp2) < Number(sig.tp1))) sig.tp2 = Number(sig.tp1) - risk;
  } else {
    if (!(Number(sig.tp1) > high)) sig.tp1 = mid + risk * 1.5;
    if (!(Number(sig.tp2) > Number(sig.tp1))) sig.tp2 = Number(sig.tp1) + risk;
  }
  const risk2 = Math.abs(Number(sig.sl) - Number(sig.entry)) || 0.0001;
  /* WAIT-GUARD */
  if (String(sig.verdict || "").toUpperCase() === "WAIT") {
    sig.entry_low = 0; sig.entry_high = 0; sig.entry = 0;
    sig.sl = 0; sig.stop_loss = 0;
    sig.tp1 = 0; sig.tp2 = 0; sig.tp3 = 0;
    sig.rr_tp1 = 0; sig.rr_tp2 = 0;
    sig.risk_reward = "0";
    sig.engines_agree = false;
    return sig;
  }
  sig.risk_reward = (Math.abs(Number(sig.tp1) - Number(sig.entry)) / risk2).toFixed(2);
  sig.stop_loss = sig.sl;
  return sig;
}
module.exports = { analyze };



















module.exports.SYS_SCAN = SYS_SCAN;


const SYS_RULES = `
DIRECTION RULE (highest priority, overrides everything above):
- Return WAIT only when the chart is truly unreadable: heavy chop with no structure, price stuck mid-range with no level near, or high impact news inside 15 minutes.
- Otherwise you MUST choose BUY or SELL. Never answer WAIT just because you are unsure.
- Choose direction from H4 and H1 trend first, then M15/M5 structure (higher highs, lower lows, break of structure). Bullish higher timeframes = BUY. Bearish = SELL.
- If higher timeframes disagree, follow the direction price is reacting to on M15 right now and make the setup tighter and more conservative.
- ENTRY is always a LIMIT order, never market:
  BUY  -> entry = buy limit at the nearest pullback support below current price.
  SELL -> entry = sell limit at the nearest rally resistance above current price.
- Always fill stop_loss, tp1, tp2 and risk_reward so the plan is complete.
- In reason write 1-2 short plain sentences: the direction, why, and what price must do first. No technical jargon.
- If macro stance is bullish or bearish you may NOT return WAIT unless the last 3 M15 candles all sit inside one small range. In that case pick the stance direction and put the limit at the range edge.
- If price is mid-range with no level near, still give a limit entry at the range edge in the stance direction, do not wait.
- Aim to produce BUY or SELL on at least 3 out of 4 analyses.
`;

function swingLines(m15, h1) {
  function sw(cs, n) {
    const out = [];
    for (let i = 2; i < cs.length - 2; i++) {
      const c = cs[i];
      if (c.h >= cs[i-1].h && c.h >= cs[i-2].h && c.h >= cs[i+1].h && c.h >= cs[i+2].h) out.push(c.h);
      if (c.l <= cs[i-1].l && c.l <= cs[i-2].l && c.l <= cs[i+1].l && c.l <= cs[i+2].l) out.push(c.l);
    }
    return out.slice(-n);
  }
  const hs = sw(m15, 4), ls = sw(m15, 4), hh = sw(h1, 3), ll = sw(h1, 3);
  return 'NUMERIC LEVELS (use these exact numbers, never invent)' + String.fromCharCode(10) +
    'M15 swing highs: ' + hs.join(', ') + String.fromCharCode(10) +
    'M15 swing lows: ' + ls.join(', ') + String.fromCharCode(10) +
    'H1 swing highs: ' + hh.join(', ') + String.fromCharCode(10) +
    'H1 swing lows: ' + ll.join(', ') + String.fromCharCode(10) +
    'Typical gold spread: about 0.30 points. Include this cost when judging R:R.';
}
