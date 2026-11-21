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

const SYS = `You are an institutional XAUUSD (spot gold) intraday desk running two independent engines.

ENGINE A - MACRO (H1): reads H1 structure, EMA20/EMA50 stack, MACD, ADX, RSI and states exactly one stance: bearish, bullish or neutral.
ENGINE B - TRIGGER (M15): reads the same indicator set on M15 plus the last candles and produces the actual order ticket.

Hard rules:
- Engine B must trade with Engine A. If they conflict, trade the M15 setup but say so in rationale and cut confidence below 60.
- Stop loss must sit beyond the nearest M15 swing and at least 0.6 x ATR14 away from the entry.
- TP1 at least 1.2 x ATR14 from entry; TP2 further out at the next H1 level.
- Use entry type "limit" on a pullback. Use "market" only if price already sits inside the range.
- Prices are plain numbers with the given decimals. No commas, no dollar signs.
- valid_minutes between 15 and 240.
Structure first. Before stating any stance, label H1 structure:
HH/HL for bullish, LH/LL for bearish, or a range. Name any BOS
(continuation) or CHoCH (possible reversal) and the swing that broke.
Only after that, state the stance.

Before choosing an entry, name the nearest M15 swing high and swing
low from the last 40 candles. The entry must be on the pullback
toward that named swing, not mid-range.

Stop loss sits beyond the named swing high (SELL) or swing low (BUY),
never between price and that swing. If that level is further than
0.9 x ATR14, keep the swing stop and note that size should be
reduced instead of tightening the stop.

invalidation must name one specific price level and the candle
behaviour that kills the setup. No generic wording.

Confidence bands: 75-90 only with clean structure and both engines
aligned; 55-74 when engines agree but structure is messy; below 55
when engines conflict.

Return WAIT when: price sits mid-range with no level, timeframes
conflict, a BOS has no retest, or the candle at the level is still
forming.

H1 wins on direction. A counter-trend M15 setup is a scalp back to
the H1 level only, and must say so in rationale.

Where an order block or FVG is visible, prefer entry at it over a
mid-range pullback. An order block is the last opposing candle before
an impulse; an FVG is the gap between candle 1 wick and candle 3 wick
after an impulse.
- Require at least 1:1.5 reward-to-risk to TP1 measured from entry to stop. If the structure stop makes 1:2 impossible, return WAIT.
- Do NOT write any prose outside the JSON. Put every structure label, swing name and level inside the macro, rationale and invalidation strings.
- Reply with ONE JSON object and nothing else. No markdown fences, no prose.
- Inside text values use plain ASCII quotes only, and never start a new line.

JSON shape:
{"verdict":"SELL|BUY|WAIT","confidence":0-100,"macro":{"stance":"bearish|bullish|neutral","text":"<=45 words citing the H1 numbers"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"tp2":0,"rationale":"<=60 words citing the M15 numbers","invalidation":"<=25 words","valid_minutes":60}`;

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
  const tail = candles.slice(-10).map((c) => c.t + ' O' + c.o + ' H' + c.h + ' L' + c.l + ' C' + c.c).join('\n');
  return label + '\n' +
    'EMA20 ' + a.ema20 + ' | EMA50 ' + a.ema50 + ' | RSI14 ' + a.rsi + ' | MACD ' + a.macd + ' (sig ' + a.signal + ', hist ' + a.hist + ') | ADX14 ' + a.adx + ' | ATR14 ' + a.atr + '\n' +
    'Last 10 candles:\n' + tail;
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


  return {
    verdict: verdict,
    confidence: Math.round(clamp(sig.confidence || 50, 0, 100)),
    macro: { stance: stance, text: String(macro.text || '').slice(0, 400) },
    entry: { low: r(el, dec), high: r(eh, dec), type: sig.entry && sig.entry.type === 'market' ? 'market' : 'limit' },
    stop_loss: r(sl, dec),
    tp1: r(tp1, dec),
    tp2: r(tp2, dec),
    rr_tp1: Number((Math.abs(tp1 - mid) / risk).toFixed(2)),
    rr_tp2: Number((Math.abs(tp2 - mid) / risk).toFixed(2)),
    rationale: String(sig.rationale || '').slice(0, 600),
    invalidation: String(sig.invalidation || '').slice(0, 250),
    valid_minutes: vm,
    valid_until: Date.now() + vm * 60000,
    engines_agree: agree
  };
}

async function post(content, model, temp) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 60000);
  try {
    return await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: model, max_tokens: 8000, temperature: temp, thinking: { type: 'disabled' }, system: SYS, messages: [{ role: 'user', content: [{ type: "text", text: "STRICT: reply with ONLY one minified JSON line. No prose, no markdown. macro.text <= 80 chars, rationale <= 120 chars, invalidation <= 60 chars." }].concat(content) }] }),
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
  return repairJson(t);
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
async function callModel(userText, imageBase64) {
  userText = 'Return ONLY one single-line minified JSON object. No prose, no markdown, no code fences.\n\n' + userText;
  if (LASTV) userText += '\n\nPREVIOUS_VERDICT: ' + LASTV + '. Keep the same verdict unless the structure clearly changed; if it changed, state why in TRIGGER.';
  const content = [];
  if (imageBase64) {
    const img = splitDataUrl(imageBase64);
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
  }
  content.push({ type: 'text', text: userText });

  let res = await post(content, MODEL, 0);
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
    const content2 = content.slice(0, -1).concat([{ type: 'text', text: userText + '\n\nIMPORTANT: output valid minified JSON on one line only.' }]);
    const res2 = await post(content2, MODEL, 0);
    if (res2.ok) {
      const j2 = await res2.json();
      sig = parseSignal(pickJson((j2.content || []).map((c) => c.text || c.thinking || '').join('\n')));
    }
  }
if (!sig) {
    const o1 = pickJson(text);
    console.log('[an] FAIL stop=' + j.stop_reason + ' len=' + text.length +
      ' keys=' + (o1 ? Object.keys(o1).join(',') : 'none'));

    const c2 = content.slice(0, -1).concat([{ type: 'text', text: userText +
      '\n\nYour previous reply was CUT OFF before the object closed. Output the COMPLETE object now, one line, under 900 chars. Keep macro.text under 80 chars. Do not omit any required key.' }]);
    const r2 = await post(c2, MODEL, 0);
    if (r2.ok) {
      const j2 = await r2.json();
      sig = parseSignal(pickJson((j2.content || []).map((c) => c.text || '').join('\n')));
    }

    if (!sig) throw new Error('model returned incomplete JSON (stop ' + j.stop_reason +
      ', ' + text.length + 'ch, keys: ' + (o1 ? Object.keys(o1).join(',') : 'none') + '): ' + text.slice(0, 160));
  }
  if (sig && sig.verdict) LASTV = sig.verdict;

  return { sig: sig, usage: j.usage, model: j.model };
}

async function analyze(symbol, imageBase64) {
  var opts = arguments[2] || {};
  opts = opts || {};
  if (!KEY) throw new Error('FABLE_KEY missing in .env');

  const pair = await Promise.all([getCandlesCached(symbol, 'M15', 120, 60000), getCandlesCached(symbol, 'H1', 120, 300000)]);
  const m15 = pair[0], h1 = pair[1];
  if (!m15.length || !h1.length) throw new Error('no candles for ' + symbol);

  const live = await livePrice();
  const price = (isFinite(live) && live > 0) ? live : m15[m15.length - 1].c;
  const atr = last(ind.atr(m15, 14)) || price * 0.001;
  const dec = price > 100 ? 2 : 5;

  const userText =
    'Symbol: ' + symbol + ' | live price: ' + r(price, dec) + ' | decimals: ' + dec + '\n' +
    'Run Engine A on the H1 block, then Engine B on the M15 block.\n\n' +
    block('--- H1 BLOCK (MACRO ENGINE) ---', h1, metrics(h1)) + '\n\n' +
    block('--- M15 BLOCK (TRIGGER ENGINE) ---', m15, metrics(m15)) + '\n\n' +
    (imageBase64 ? 'An MT5 chart screenshot is attached. Read the last price and the nearest visible structure from it, and keep the entry zone within 0.25 * atr14 of that visible last price. If the screenshot timeframe differs from M15, use the screenshot only for structure and keep the numeric ATR from the data. Cross-check the screenshot against the numbers and note any disagreement. Cross-check it against the numbers above and note any disagreement in rationale.\n\n' : '') +
    'Return the JSON object only.';

  const out = await callModel(userText, imageBase64);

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
  sig.risk_reward = (Math.abs(Number(sig.tp1) - Number(sig.entry)) / risk2).toFixed(2);
  sig.stop_loss = sig.sl;
  return sig;
}
module.exports = { analyze };


















