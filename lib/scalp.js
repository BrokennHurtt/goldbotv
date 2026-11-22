'use strict';
require('./envload')();
const { getCandles } = require('./market');

const BASE = (process.env.FABLE_BASE_URL || 'https://api.fableaiapi.com').replace(/\/+$/, '');
const KEY = process.env.FABLE_KEY || '';
const MODEL = process.env.FABLE_MODEL || 'claude-fable-5-2';

const SYS = `You are an XAUUSD (spot gold) scalping desk. M5 is the trigger, M15 is the context. You receive indicators plus recent candles of each.

RULES
- Trade only when M15 direction and M5 trigger agree. Otherwise WAIT.
- Price must sit within 0.3 x ATR14(M5) of a named M5 level (swing, FVG, order block). Otherwise WAIT.
- Entry zone width max 0.2 x ATR14(M5) and within 0.3 x ATR14(M5) of live price.
- Stop beyond the M5 swing. Distance from entry midpoint 0.4 to 1.0 x ATR14(M5). Outside that: WAIT.
- tp1 = entry midpoint plus 1.2 x risk minimum. If impossible: WAIT.
- rr_tp1 = distance from entry midpoint to tp1 divided by risk, 2 decimals.
- valid_minutes: 15 to 30.
- confidence: 80-95 clean setup at a named level; 65-79 acceptable; 50-64 weak; WAIT 0-49.
- engines_agree is true only when M15 and M5 point the same way.
- WAIT means entry.low, entry.high, stop_loss, tp1, rr_tp1 are all 0 and engines_agree is false.
- rationale: max 35 words, must name the M5 trigger.
- invalidation: max 12 words.
- Every price must appear in the data. Plain numbers with the given decimals.
- Do not explain your reasoning. Output the JSON object immediately, nothing before it.

JSON:
{"verdict":"BUY|SELL|WAIT","confidence":0-100,"engines_agree":true,"macro":{"stance":"bullish|bearish|neutral","text":"max 25 words"},"entry":{"low":0,"high":0,"type":"limit|market"},"stop_loss":0,"tp1":0,"rr_tp1":0,"rationale":"max 35 words","invalidation":"max 12 words","valid_minutes":20}`;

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
function metrics(c) {
  const closes = c.map(function (x) { return x.c; });
  return {
    ema20: r2(last(emaSeries(closes, 20))),
    ema50: r2(last(emaSeries(closes, 50))),
    rsi: r2(rsiLast(closes, 14)),
    atr: r2(atrLast(c, 14))
  };
}
function block(label, c, a) {
  const tail = c.slice(-15).map(function (x) {
    const t = new Date(x.t > 1e12 ? x.t : x.t * 1000).toISOString().slice(5, 16).replace('T', ' ');
    return t + ' O' + x.o + ' H' + x.h + ' L' + x.l + ' C' + x.c;
  }).join(String.fromCharCode(10));
  return label + String.fromCharCode(10) +
    'EMA20 ' + a.ema20 + ' | EMA50 ' + a.ema50 + ' | RSI14 ' + a.rsi + ' | ATR14 ' + a.atr +
    String.fromCharCode(10) + 'Last candles (oldest to newest):' + String.fromCharCode(10) + tail;
}
function pickJson(s) {
  const t = String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/[\u201C\u201D]/g, '"');
  const cands = [];
  cands.push(t);
  if (t.charAt(0) !== '{') cands.push('{' + t);
  for (let k = t.lastIndexOf('{'); k >= 0; k = t.lastIndexOf('{', k - 1)) { cands.push(t.slice(k)); }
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
        max_tokens: maxTokens || 6000,
        temperature: 0.2,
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
async function analyzeScalp(symbol) {
  const sym = (symbol || process.env.SCALP_SYMBOL || 'XAUUSD').toUpperCase();
  const m5 = await getCandles(sym, 'M5', 300);
  let m15 = await getCandles(sym, 'M15', 300);
  const n5 = Array.isArray(m5) ? m5.length : 0;
  if (n5 < 25) throw new Error('no candles (m5=' + n5 + ')');
  if (!Array.isArray(m15) || m15.length < 25) m15 = agg3(m5);
  if (!Array.isArray(m15) || m15.length < 10) throw new Error('no M15 context');
  const price = m5[m5.length - 1].c;
  const text = 'Symbol: ' + sym + String.fromCharCode(10) + 'Live price: ' + price + String.fromCharCode(10) + String.fromCharCode(10) +
    block('M5', m5, metrics(m5)) + String.fromCharCode(10) + String.fromCharCode(10) +
    block('M15', m15, metrics(m15)) + String.fromCharCode(10) + String.fromCharCode(10) + 'Return the JSON now.';
  const out = await postRetry(SYS, text, 6000, 2);
  let sig = pickJson(out.text);
  if (!sig) sig = pickJson('{' + out.text);
  if (!sig || !sig.verdict) throw new Error('bad json len=' + String(out.text).length + ' tail=' + String(out.text).slice(-160));
  if (String(sig.verdict).toUpperCase() === 'WAIT') {
    sig.entry = { low: 0, high: 0, type: 'limit' };
    sig.stop_loss = 0;
    sig.tp1 = 0;
    sig.rr_tp1 = 0;
    sig.engines_agree = false;
  }
  return { at: Date.now(), symbol: sym, price: price, timeframe: 'M5', usage: out.usage, atr: metrics(m5).atr, signal: sig };
}

module.exports = { analyzeScalp: analyzeScalp, SYS: SYS };
