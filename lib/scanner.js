'use strict';
/* lib/scanner.js - 24/7 AI scanner
   Two independent filters (RSI, Swing/FVG) -> analyze() -> quality gate -> PNG card -> Telegram
   Test: node lib/scanner.js --once RSI --force --dry
*/
const fs = require('fs');
const path = require('path');
require('./envload')();
const { analyze, SYS_SCAN } = require('./analyze');
const { getCandles } = require('./market');
const { makeCard } = require('./card');

const CFG = {
  symbol: process.env.SCANNER_SYMBOL || 'XAUUSD',
  slots: [{ name: 'RSI', minute: 0 }, { name: 'FVG', minute: 30 }],
  maxAlertsPerDay: 5,
  minConfidence: 75,
  minRR: 1.5,
  newsBlockMinutes: 30,
  cooldownMs: 2 * 3600 * 1000,
  rsiLow: 40,
  rsiHigh: 60,
  zoneAtrMult: 0.5,
  swingLookback: 40,
  tgToken: process.env.BOT_TOKEN || '',
  tgChat: process.env.ADMIN_CHAT_ID || '',
  base: process.env.SCANNER_BASE || ('http://127.0.0.1:' + (process.env.PORT || 3000))
};

const STATE_PATH = path.join(__dirname, '..', 'scanner-state.json');
let state = { enabled: false, scans: 0, aiCalls: 0, alerts: 0, alertsToday: 0, alertDay: '', lastSlot: {}, lastError: '', cooldown: {}, log: [] };
let timer = null;
let busy = false;

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    state = Object.assign(state, j);
  } catch (e) {}
  if (!state.lastSlot) state.lastSlot = {};
  if (!state.cooldown) state.cooldown = {};
  if (!Array.isArray(state.log)) state.log = [];
  if (!state.filters) state.filters = { RSI: true, FVG: true };
}
function save() {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch (e) {}
}
function log(msg) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + msg;
  state.log.unshift(line);
  if (state.log.length > 60) state.log.length = 60;
  console.log('[scanner] ' + line);
}

function num(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const m = String(v).replace(',', '.').match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}
function rsi14(closes, p) {
  p = p || 14;
  if (!closes || closes.length < p + 1) return null;
  let g = 0, l = 0;
  for (let i = closes.length - p; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  const ag = g / p, al = l / p;
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}
function atr14(c, p) {
  p = p || 14;
  if (!c || c.length < p + 1) return null;
  let s = 0;
  for (let i = c.length - p; i < c.length; i++) {
    const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
    s += tr;
  }
  return s / p;
}
function nearestZone(c, price) {
  const lb = Math.min(CFG.swingLookback, c.length);
  const part = c.slice(-lb);
  let sh = -Infinity, slo = Infinity;
  for (const k of part) { if (k.h > sh) sh = k.h; if (k.l < slo) slo = k.l; }
  const dHi = Math.abs(price - sh), dLo = Math.abs(price - slo);
  let best = { type: 'swing', dist: Math.min(dHi, dLo), level: dHi < dLo ? sh : slo };
  const from = Math.max(2, c.length - 60);
  for (let i = c.length - 3; i >= from; i--) {
    const A = c[i - 2], C = c[i];
    if (A.h < C.l) {
      const lo = A.h, hi = C.l;
      const d = price > hi ? price - hi : (price < lo ? lo - price : 0);
      if (d < best.dist) best = { type: 'FVG', dist: d, level: (lo + hi) / 2 };
    }
    if (A.l > C.h) {
      const lo = C.h, hi = A.l;
      const d = price > hi ? price - hi : (price < lo ? lo - price : 0);
      if (d < best.dist) best = { type: 'FVG', dist: d, level: (lo + hi) / 2 };
    }
  }
  return best;
}

function rrValue(sig) {
  const a = num(sig.rr_tp1), b = num(sig.rr_tp2);
  if (a !== null && a > 0 && b !== null && b > 0) return Math.max(a, b);
  if (a !== null && a > 0) return a;
  if (b !== null && b > 0) return b;
  const raw = sig.risk_reward;
  if (raw === null || raw === undefined) return null;
  const t = String(raw);
  if (t.indexOf(':') > -1) {
    const v = parseFloat(t.split(':')[1]);
    return isFinite(v) && v > 0 ? v : null;
  }
  const n = num(raw);
  return n !== null && n > 0 && n < 100 ? n : null;
}
function isChoppy(sig) {
  if (sig.choppy === true) return true;
  const m = sig.macro && typeof sig.macro === 'object' ? String(sig.macro.text || '') : String(sig.macro || '');
  const t = (m + ' ' + String(sig.rationale || '') + ' ' + String(sig.notes || '')).toLowerCase();
  return t.indexOf('choppy') > -1;
}
function enginesAgree(sig) {
  const e = sig.engines || sig.engine;
  let vals = [];
  if (Array.isArray(e)) vals = e;
  else if (e && typeof e === 'object') vals = Object.keys(e).map(function (k) { return e[k]; });
  vals = vals.map(function (x) {
    if (typeof x === 'string') return x;
    return String((x && (x.bias || x.verdict || x.direction || x.dir)) || '');
  }).map(function (x) { return x.toLowerCase(); }).filter(Boolean);
  if (!vals.length) return true;
  const bull = vals.filter(function (v) { return v.indexOf('bull') > -1 || v.indexOf('buy') > -1 || v.indexOf('long') > -1; }).length;
  const bear = vals.filter(function (v) { return v.indexOf('bear') > -1 || v.indexOf('sell') > -1 || v.indexOf('short') > -1; }).length;
  return bull === vals.length || bear === vals.length;
}
function gate(sig) {
  const v = String(sig.verdict || '').toUpperCase();
  if (v !== 'BUY' && v !== 'SELL') return { ok: false, why: 'verdict ' + (v || 'empty') };
  const c = num(sig.confidence);
  if (c === null || c < CFG.minConfidence) return { ok: false, why: 'confidence ' + c };
  if (sig.engines_agree === false) return { ok: false, why: 'engines disagree' };
  if (isChoppy(sig)) return { ok: false, why: 'choppy' };
  const rr = rrValue(sig);
  if (rr === null || rr < CFG.minRR) return { ok: false, why: 'rr ' + rr };
  return { ok: true };
}
async function newsSoon() {
  try {
    const ctrl = new AbortController();
    const to = setTimeout(function () { ctrl.abort(); }, 8000);
    const r = await fetch(CFG.base + '/api/news', { signal: ctrl.signal });
    clearTimeout(to);
    const j = await r.json();
    const items = Array.isArray(j) ? j : (j.news || j.items || []);
    const now = Date.now();
    for (const it of items) {
      const raw = it.datetime || it.date || it.time || it.ts || it.timestamp;
      if (!raw) continue;
      const t = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
      if (!isFinite(t)) continue;
      const d = t - now;
      if (d > -300000 && d < CFG.newsBlockMinutes * 60000) {
        const imp = String(it.impact || it.importance || '').toUpperCase();
        if (!imp || imp[0] === 'H') return it;
      }
    }
  } catch (e) { log('news check skipped: ' + e.message); }
  return null;
}

function sessionName(d) {
  const h = d.getUTCHours();
  if (h >= 12 && h < 16) return 'LONDON/NY';
  if (h >= 7 && h < 12) return 'LONDON';
  if (h >= 16 && h < 21) return 'NEW YORK';
  if (h >= 0 && h < 7) return 'ASIA';
  return 'CLOSED';
}
function cardData(sig, filter) {
  const now = new Date();
  const clean = function (v) {
    const n = num(v);
    if (n === null || n === 0) return '-';
    return String(v);
  };
  const rr = rrValue(sig);
  const h1 = sig.macro && sig.macro.text ? String(sig.macro.text) : String(sig.macro || '');
  let entry = String(sig.entry || '');
  if (sig.entry_low && sig.entry_high) {
    const lo = num(sig.entry_low), hi = num(sig.entry_high);
    if (lo !== null && hi !== null) entry = lo.toFixed(2) + ' - ' + hi.toFixed(2);
  }
  return {
    verdict: String(sig.verdict || '').toUpperCase(),
    confidence: num(sig.confidence) || 0,
    entry: entry,
    sl: clean(sig.stop_loss !== undefined ? sig.stop_loss : sig.sl),
    tp1: clean(sig.tp1),
    tp2: clean(sig.tp2),
    scanner: filter,
    rr: rr === null ? '-' : '1:' + rr.toFixed(1),
    h1: h1.slice(0, 90),
    m15: String(sig.rationale || '').slice(0, 90),
    symbol: CFG.symbol,
    time: now.toISOString().slice(11, 16) + ' UTC',
    session: sessionName(now)
  };
}
function caption(cd) {
  return '<b>' + cd.verdict + ' ' + cd.symbol + '</b>  ' + cd.confidence + '%\n' +
    'Filter: ' + cd.scanner + '  |  R:R ' + cd.rr + '\n' +
    'Entry: ' + cd.entry + '\nSL: ' + cd.sl + '  TP1: ' + cd.tp1 + '  TP2: ' + cd.tp2 + '\n' +
    cd.time + '  ' + cd.session;
}
async function sendPhoto(png, cap) {
  if (!CFG.tgToken || !CFG.tgChat) throw new Error('BOT_TOKEN / ADMIN_CHAT_ID missing');
  const fd = new FormData();
  fd.append('chat_id', CFG.tgChat);
  fd.append('caption', cap);
  fd.append('parse_mode', 'HTML');
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'signal.png');
  const r = await fetch('https://api.telegram.org/bot' + CFG.tgToken + '/sendPhoto', { method: 'POST', body: fd });
  const j = await r.json().catch(function () { return {}; });
  if (!j.ok) throw new Error('telegram: ' + (j.description || r.status));
}

function dayKey() { return new Date().toISOString().slice(0, 10); }
function capLeft() {
  if (state.alertDay !== dayKey()) { state.alertDay = dayKey(); state.alertsToday = 0; }
  return CFG.maxAlertsPerDay - state.alertsToday;
}

async function runFilter(name, opts) {
  opts = opts || {};
  state.scans++;
  const m15 = await getCandles(CFG.symbol, 'M15', 200);
  if (!Array.isArray(m15) || m15.length < 30) throw new Error('no candles for ' + CFG.symbol);
  const closes = m15.map(function (c) { return c.c; });
  const price = closes[closes.length - 1];
  const a = atr14(m15, 14);
  let trigger = false, detail = '';
  if (name === 'RSI') {
    const r = rsi14(closes, 14);
    trigger = r !== null && (r < CFG.rsiLow || r > CFG.rsiHigh);
    detail = 'RSI ' + (r === null ? 'n/a' : r.toFixed(1));
  } else {
    const z = nearestZone(m15, price);
    trigger = a !== null && z.dist <= CFG.zoneAtrMult * a;
    detail = z.type + ' ' + z.level.toFixed(2) + ' dist ' + z.dist.toFixed(2) +
      ' (limit ' + (a === null ? 'n/a' : (CFG.zoneAtrMult * a).toFixed(2)) + ')';
  }
  log(name + ': price ' + price + ' ' + detail + ' -> ' + (trigger ? 'TRIGGER' : 'no'));
  if (!trigger && !opts.force) return { triggered: false, detail: detail };
  if (opts.force && !trigger) log(name + ': forced run (filter did not trigger)');

  state.aiCalls++;
  const out = await analyze(CFG.symbol, null, { sys: SYS_SCAN });
  if (!out || typeof out !== 'object') throw new Error('analyze returned nothing');
  if (out.usage) state.tokens = (state.tokens || 0) + (num(out.usage.input_tokens) || 0) + (num(out.usage.output_tokens) || 0);
  const sig = out.signal || out;
  if (!sig || typeof sig !== 'object') throw new Error('analyze returned no signal');
  const g = gate(sig);
  if (!g.ok) { log(name + ': gate rejected -> ' + g.why); return { triggered: true, sent: false, why: g.why, sig: sig }; }
  if (capLeft() <= 0) { log(name + ': daily cap reached'); return { triggered: true, sent: false, why: 'daily cap', sig: sig }; }

  const news = await newsSoon();
  if (news) { log(name + ': news window blocked'); return { triggered: true, sent: false, why: 'news', sig: sig }; }

  const cd = cardData(sig, name);
  const ck = name + '|' + cd.verdict;
  if (state.cooldown[ck] && Date.now() - state.cooldown[ck] < CFG.cooldownMs) {
    log(name + ': cooldown ' + ck);
    return { triggered: true, sent: false, why: 'cooldown', sig: sig };
  }

  const png = await makeCard(cd);
  if (opts.dry) {
    const p = path.join(__dirname, '..', 'scanner-test-' + name + '.png');
    fs.writeFileSync(p, png);
    log('dry run: card saved ' + path.basename(p) + ' (' + png.length + ' bytes)');
    return { triggered: true, sent: false, dry: true, card: cd, sig: sig, bytes: png.length };
  }
  await sendPhoto(png, caption(cd));
  state.alerts++;
  state.alertsToday++;
  state.cooldown[ck] = Date.now();
  log(name + ': ALERT SENT ' + cd.verdict + ' ' + cd.confidence + '%');
  return { triggered: true, sent: true, card: cd, sig: sig };
}

async function tick() {
  if (!state.enabled) return;
  if (busy) { timer = setTimeout(tick, 3000); return; }
  const now = new Date();
  for (const s of CFG.slots) {
    if (now.getUTCMinutes() !== s.minute) continue;
    if (state.filters && state.filters[s.name] === false) continue;
    const key = now.toISOString().slice(0, 13);
    if (state.lastSlot[s.name] === key) continue;
    state.lastSlot[s.name] = key;
    save();
    busy = true;
    try { await runFilter(s.name, {}); }
    catch (e) { state.lastError = e.message; log(s.name + ' ERROR ' + e.message); }
    finally { busy = false; save(); if (state.enabled) timer = setTimeout(tick, 15000); }
    return;
  }
}
function start() {
  state.enabled = true;
  save();
  if (!timer) timer = setTimeout(tick, 0);
  log('scanner started');
  return status();
}
function stop() {
  state.enabled = false;
  save();
  if (timer) { clearTimeout(timer); timer = null; }
  log('scanner stopped');
  return status();
}
function resume() {
  if (state.enabled && !timer) { timer = setTimeout(tick, 0); log('scanner resumed'); }
}
function status() {
  return {
    enabled: state.enabled,
    scans: state.scans,
    aiCalls: state.aiCalls, tokens: state.tokens || 0,
    alerts: state.alerts,
    alertsToday: state.alertsToday,
    maxAlertsPerDay: CFG.maxAlertsPerDay,
    symbol: CFG.symbol,
    slots: CFG.slots,
    filters: state.filters || { RSI: true, FVG: true },
    lastError: state.lastError,
    log: state.log.slice(0, 20)
  };
}

load();
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.indexOf('--once') > -1) {
    let name = 'RSI';
    if (args.indexOf('FVG') > -1) name = 'FVG';
    runFilter(name, { force: args.indexOf('--force') > -1, dry: args.indexOf('--dry') > -1 })
      .then(function (r) {
        save();
        const out = { triggered: r.triggered, sent: r.sent, why: r.why, detail: r.detail, bytes: r.bytes };
        if (r.card) out.card = r.card;
        if (r.sig) { out.sigKeys = Object.keys(r.sig); out.sig = r.sig; }
        console.log(JSON.stringify(out, null, 2));
      })
      .catch(function (e) { console.error('ERR', e.message); process.exit(1); });
  } else {
    console.log('usage: node lib/scanner.js --once [RSI|FVG] [--force] [--dry]');
  }
}
function setFilters(patch) {
  if (!state.filters) state.filters = { RSI: true, FVG: true };
  if (patch && typeof patch === 'object') {
    if (typeof patch.RSI === 'boolean') state.filters.RSI = patch.RSI;
    if (typeof patch.FVG === 'boolean') state.filters.FVG = patch.FVG;
  }
  save();
  return status();
}
module.exports = { start: start, stop: stop, resume: resume, status: status, runFilter: runFilter, load: load, setFilters: setFilters, gate: gate, cardData: cardData, sendPhoto: sendPhoto, caption: caption };
