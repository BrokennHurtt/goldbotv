'use strict';
const fs = require('fs');
const path = require('path');
const { analyzeEngine } = require('./engine');
const { makeCard } = require('./card');
const { getCandles } = require('./market');
const store = require('./store');

const TOKEN = process.env.BOT_TOKEN || '';
const CHAT = process.env.ADMIN_CHAT_ID || '';
const STATE_PATH = path.join(__dirname, '..', 'scanner-state.json');

const CFG = {
  symbol: 'XAUUSD',
  mode: 'intraday',
  intervalMin: 15,
  maxPerDay: Number(process.env.MAX_PER_DAY || 999),
  cooldownMin: 60
};

let st = {
  running: false,
  dayKey: '',
  alertsToday: 0,
  lastScan: 0,
  symbol: { state: 'quiet', key: '', level: null, side: null, at: 0, triggered: false },
  log: []
};

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (j && typeof j === 'object') st = Object.assign(st, j);
  } catch (e) {}
  return st;
}
function save() {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(st)); } catch (e) {}
}
function dayKey() { return new Date().toISOString().slice(0, 10); }
function fmt(v, d) {
  if (v == null || !isFinite(v)) return '-';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function plainLevel(n) {
  n = String(n || '');
  if (/swing high/i.test(n)) return 'SWING HIGH';
  if (/swing low/i.test(n)) return 'SWING LOW';
  if (/bear FVG/i.test(n)) return 'BEAR FVG';
  if (/bull FVG/i.test(n)) return 'BULL FVG';
  if (/bpr/i.test(n)) return 'BPR';
  if (/^ob$/i.test(n) || /order block/i.test(n)) return 'OB';
  return 'LEVEL';
}

async function sendText(text) {
  if (!TOKEN || !CHAT) throw new Error('no BOT_TOKEN / ADMIN_CHAT_ID');
  const r = await fetch('https://api.telegram.org/bot' + TOKEN + '/sendMessage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT, text: text, parse_mode: 'HTML' })
  });
  if (!r.ok) throw new Error('tg ' + r.status + ' ' + String(await r.text()).slice(0, 200));
  return true;
}

async function sendPhotoSafe(png, cap) {
  let lastErr = '';
  for (let i = 0; i < 2; i++) {
    try { await sendPhoto(png, cap); return 'photo'; }
    catch (e) {
      lastErr = String((e && e.message) || e);
      if (i === 0) await new Promise(function (r) { setTimeout(r, 600); });
    }
  }
  try { await sendText(cap); return 'text'; }
  catch (e) { lastErr = String((e && e.message) || e); }
  try {
    st.log.push({ at: Date.now(), v: 'SENDFAIL', score: 0, action: lastErr.slice(0, 60) });
    st.log = st.log.slice(-60);
    save();
  } catch (e) {}
  return 'fail';
}

async function sendPhoto(png, caption) {
  if (!TOKEN || !CHAT) throw new Error('no BOT_TOKEN / ADMIN_CHAT_ID');
  const fd = new FormData();
  fd.append('chat_id', CHAT);
  fd.append('caption', caption);
  fd.append('parse_mode', 'HTML');
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'card.png');
  const r = await fetch('https://api.telegram.org/bot' + TOKEN + '/sendPhoto', { method: 'POST', body: fd });
  if (!r.ok) throw new Error('tg ' + r.status + ' ' + String(await r.text()).slice(0, 200));
  return true;
}

function cardData(out, candles) {
  const s = out.signal, ind = out.indicators, dec = out.decimals;
  const mid = (Number(s.entry.low) + Number(s.entry.high)) / 2;
  return {
    symbol: out.symbol,
    time: new Date(out.at).toISOString().slice(11, 16) + ' UTC',
    verdict: s.verdict,
    confidence: s.confidence,
    scanner: String(out.mode || '').toUpperCase(),
    rr: '1:' + Number(s.rr_tp1 || 0).toFixed(1),
    entry: fmt(mid, dec),
    sl: fmt(s.stop_loss, dec),
    tp1: fmt(s.tp1, dec),
    tp2: fmt(s.tp2, dec),
    h1: 'Trend ' + ind.trend,
    m15: 'ADX ' + ind.adx + ' | RSI ' + ind.rsi,
    session: String(out.session || ind.session || '').toUpperCase(),
    candles: candles || [],
    entryRaw: mid,
    slRaw: s.stop_loss,
    tp1Raw: s.tp1,
    tp2Raw: s.tp2,
    decimals: dec
  };
}

function capArmed(out) {
  const s = out.signal, dec = out.decimals;
  const ind = out.indicators || {};
  const side = s.verdict === 'BUY' ? 'BUY LIMIT' : 'SELL LIMIT';
  const lvl = s.levelName ? String(s.levelName) : '-';
  const pct = Math.round(Number(s.score || s.confidence) || 0);
  const why = 'Level: ' + lvl + '. Trend ' + (ind.trend || '-') + '. RSI ' + (ind.rsi || '-') + ', ADX ' + (ind.adx || '-') + ', ATR ' + (ind.atr || '-') + '. Session ' + String(out.session || ind.session || '').toUpperCase() + '.';
  return [
    out.symbol + ' - ' + side,
    '',
    fmt(Number(s.entry.low), dec) + ' - ' + fmt(Number(s.entry.high), dec),
    'SL ' + fmt(Number(s.stop_loss), dec),
    'TP1 ' + fmt(Number(s.tp1), dec),
    'TP2 ' + fmt(Number(s.tp2), dec),
    '',
    pct + '%',
    '',
    'Reason',
    why
  ].join('\n');
}

function capTriggered(out) {
  const s = out.signal, dec = out.decimals;
  return [
    out.symbol + ' - PRICE AT ENTRY',
    '',
    fmt(Number(out.price), dec),
    '',
    'SL ' + fmt(Number(s.stop_loss), dec),
    'TP1 ' + fmt(Number(s.tp1), dec)
  ].join('\n');
}

function atrOf(c, n) {
  n = n || 14;
  if (!c || c.length < n + 1) return 0;
  let sum = 0;
  for (let i = c.length - n; i < c.length; i++) {
    const pc = Number(c[i - 1].c), h = Number(c[i].h), l = Number(c[i].l);
    sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  return sum / n;
}

function findOB(candles, side, entryLow, entryHigh) {
  try {
    const c = (candles || []).filter(function (x) {
      return x && isFinite(Number(x.o)) && isFinite(Number(x.c));
    });
    if (c.length < 25) return null;
    const atr = atrOf(c);
    if (!atr) return null;
    const lo = Math.min(Number(entryLow) || 0, Number(entryHigh) || 0);
    const hi = Math.max(Number(entryLow) || 0, Number(entryHigh) || 0);
    for (let i = c.length - 1; i >= 20; i--) {
      const o = Number(c[i].o), cl = Number(c[i].c);
      const body = Math.abs(cl - o);
      if (body < 1.2 * atr) continue;
      const up = cl > o;
      if (side === 'BUY' && !up) continue;
      if (side === 'SELL' && up) continue;
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        const jo = Number(c[j].o), jc = Number(c[j].c);
        const opposite = side === 'BUY' ? (jc < jo) : (jc > jo);
        if (!opposite) continue;
        const obLo = Math.min(jo, jc), obHi = Math.max(jo, jc);
        if (hi >= obLo - 0.5 * atr && lo <= obHi + 0.5 * atr) return { low: obLo, high: obHi };
      }
    }
    return null;
  } catch (e) { return null; }
}

function pivots(c, k) {
  const hi = [], lo = [];
  for (let i = k; i < c.length - k; i++) {
    let isH = true, isL = true;
    for (let j = 1; j <= k; j++) {
      if (Number(c[i].h) <= Number(c[i - j].h) || Number(c[i].h) <= Number(c[i + j].h)) isH = false;
      if (Number(c[i].l) >= Number(c[i - j].l) || Number(c[i].l) >= Number(c[i + j].l)) isL = false;
    }
    if (isH) hi.push({ i: i, p: Number(c[i].h) });
    if (isL) lo.push({ i: i, p: Number(c[i].l) });
  }
  return { hi: hi, lo: lo };
}

function findCHoCH(candles, side) {
  try {
    const c = (candles || []).filter(function (x) {
      return x && isFinite(Number(x.h)) && isFinite(Number(x.c));
    });
    if (c.length < 12) return false;
    const pv = pivots(c, 2);
    if (side === 'BUY') {
      if (pv.hi.length < 2) return false;
      const last = pv.hi[pv.hi.length - 1], prev = pv.hi[pv.hi.length - 2];
      if (last.p >= prev.p) return false;
      for (let i = last.i + 1; i < c.length; i++) {
        if (Number(c[i].c) > last.p) return true;
      }
      return false;
    }
    if (pv.lo.length < 2) return false;
    const lastL = pv.lo[pv.lo.length - 1], prevL = pv.lo[pv.lo.length - 2];
    if (lastL.p <= prevL.p) return false;
    for (let i = lastL.i + 1; i < c.length; i++) {
      if (Number(c[i].c) < lastL.p) return true;
    }
    return false;
  } catch (e) { return false; }
}

async function storeRow(out, s, status, candles, png, message) {
  const p = s.entry || {};
  const ind = out.indicators || {};
  const _ob = findOB(candles, s.verdict, p.low, p.high);
  const _choch = findCHoCH(candles, s.verdict);
  const _bos = ind.bos || null;

  const signalAt = Date.now();
  const row = {
    at: signalAt,
    symbol: out.symbol || 'XAUUSD',
    tf: out.tf || CFG.mode,
    engine: 'engine',
    src: 'scan',
    verdict: s.verdict,
    entry_low: Number(p.low) || null,
    entry_high: Number(p.high) || null,
    sl: Number(s.stop_loss) || null,
    tp1: Number(s.tp1) || null,
    tp2: Number(s.tp2) || null,
    confidence: Number(s.score || s.confidence) || null,
    valid_minutes: Number(s.valid_minutes) || 120,
    status: status,
    filled_at: status === 'open' ? signalAt : null,
    level_name: s.levelName || null,
    session: String(out.session || ind.session || '').toLowerCase() || null,
    sent: false,
    has_ob: Boolean(_ob),
    has_choch: Boolean(_choch),
    bos: _bos
  };

  return await store.enqueueSignalAlert(
    row,
    message,
    png ? Buffer.from(png).toString('base64') : null
  );
}

let scanLocked = false;

async function scanOnce(opts) {
  if (scanLocked) return { action: 'busy' };
  scanLocked = true;
  const previousFastMode = global.__FAST_MODE;
  try {
    global.__FAST_MODE = Boolean(opts && opts.fast);
    return await scanCore(opts);
  } finally {
    global.__FAST_MODE = previousFastMode;
    scanLocked = false;
  }
}

async function scanCore(opts) {
  opts = opts || {};
  const out = await analyzeEngine(CFG.symbol, CFG.mode);
  const s = out.signal;
  const now = Date.now();
  st.lastScan = now;
  const _dow = new Date(now).getUTCDay();
  const _uhr = new Date(now).getUTCHours();
  const _closed = (_dow === 6) || (_dow === 0 && _uhr < 22);
  const _atr0 = Number(out.indicators && out.indicators.atr) || 0;
  const _px0 = Number(out.price) || 0;
  if (!opts.force && (_closed || (_px0 > 0 && _atr0 < _px0 * 0.0005))) {
    st.log.push({ at: now, v: 'CLOSED', score: 0, action: 'market' });
    st.log = st.log.slice(-60);
    save();
    return { action: 'closed', atr: _atr0 };
  }

  if (!opts.force) {
    const _hold = Number(process.env.NEWS_HOLD_MIN || 30) * 60000;
    const _nw = await require('./news').getNews().catch(function () { return null; });
    if (_nw && _nw.events && _nw.events.length) {
      const _hit = _nw.events.find(function (e) {
        return String(e.impact).toLowerCase() === 'high' && Math.abs(Number(e.ts) - now) <= _hold;
      });
      if (_hit) {
        st.log.push({ at: now, v: 'NEWS', score: 0, action: 'held' });
        st.log = st.log.slice(-60);
        save();
        return { action: 'held', note: _hit.title, out: out };
      }
    }
  }

  if (st.dayKey !== dayKey()) { st.dayKey = dayKey(); st.alertsToday = 0; }

  const sy = st.symbol;
  let action = 'none';

  if (s.verdict !== 'BUY' && s.verdict !== 'SELL') {
    if (sy.state !== 'quiet') { sy.state = 'quiet'; sy.key = ''; sy.triggered = false; }
    st.log.push({ at: now, v: 'WAIT', score: s.score || 0, why: s.rationale || '', action: 'none' });
    st.log = st.log.slice(-60);
    save();
    return { action: 'none', out: out };
  }

  const _dstNow = (function () {
  const d = new Date(now);
  const y = d.getUTCFullYear();
  const mar = new Date(Date.UTC(y, 2, 31));
  mar.setUTCDate(31 - mar.getUTCDay());
  const oct = new Date(Date.UTC(y, 9, 31));
  oct.setUTCDate(31 - oct.getUTCDay());
  return (d >= mar && d < oct) ? 1 : 0;
})();
const _sf = String(process.env.SESSION_FILTER || '1') === '1';
const _h = new Date(now).getUTCHours() + new Date(now).getUTCMinutes() / 60;
const _from = process.env.SESSION_FROM ? Number(process.env.SESSION_FROM) : (8 - _dstNow);
const _to = process.env.SESSION_TO ? Number(process.env.SESSION_TO) : (17 - _dstNow);
if (_sf && !opts.force && (_h < _from || _h >= _to)) {
  st.log.push({ at: now, v: 'SESSION', score: 0, action: 'outside' });
  st.log = st.log.slice(-60);
  save();
  return { action: 'outside', hour: _h };
}
  const _rows = await store.listActiveSignals();
  const _busy = (_rows || []).find(function (r) {
    return (!r.src || r.src === 'scan') &&
      (r.status === 'pending' || r.status === 'open');
  });
  if (_busy) {
    const _why = 'Busy #' + _busy.id + ' ' + _busy.status + ' - waiting TP/SL';
    st.log.push({ at: now, v: 'WAIT', score: s.score || 0, why: _why, action: 'none' });
    st.log = st.log.slice(-60); save();
    return { action: 'none', out: out };
  }
const key = s.verdict + '@' + Number(s.level).toFixed(2);
  const isLimit = s.entry && s.entry.type === 'limit';

  if (sy.key !== key) {
    const cooldownOk = !sy.at || (now - sy.at) > CFG.cooldownMin * 60000;
    const dayOk = st.alertsToday < CFG.maxPerDay;
    if (opts.force || (cooldownOk && dayOk)) {
      if (!opts.dry) {
        const _cs = await getCandles(out.symbol, 'M15', 90).catch(function(){ return []; });
        const png = await makeCard(cardData(out, _cs));
        const signalId = await storeRow(
          out, s, 'pending', _cs, png,
          buildMsg(out, s, 'LIMIT')
        );
        if (signalId === 0) {
          st.log.push({ at: now, v: 'WAIT', score: s.score || 0, why: 'Database active signal guard', action: 'none' });
          st.log = st.log.slice(-60);
          save();
          return { action: 'none', out: out };
        }

      }
      st.alertsToday++;
      action = 'alert';
    } else {
      action = 'skipped';
    }
    if (action === 'alert') {
    sy.key = key;
    sy.level = s.level;
    sy.side = s.verdict;
    sy.at = now;
    sy.state = isLimit ? 'armed' : 'triggered';
    sy.triggered = !isLimit;
    }
  } else if (isLimit && !sy.triggered) {
    const lo = Number(s.entry.low), hi = Number(s.entry.high);
    if (out.price >= lo && out.price <= hi) {
      if (!opts.dry) {
        const _cs = await getCandles(out.symbol, 'M15', 90).catch(function(){ return []; });
        const png = await makeCard(cardData(out, _cs));
        const signalId = await storeRow(
          out, s, 'open', _cs, png,
          buildMsg(out, s, 'NOW')
        );
        if (signalId === 0) {
          st.log.push({ at: now, v: 'WAIT', score: s.score || 0, why: 'Database active signal guard', action: 'none' });
          st.log = st.log.slice(-60);
          save();
          return { action: 'none', out: out };
        }

      }
      sy.triggered = true;
      sy.state = 'triggered';
      action = 'triggered';
    }
  }

  st.log.push({ at: now, v: s.verdict, score: s.score || 0, action: action });
  st.log = st.log.slice(-60);
  save();
  return { action: action, out: out };
}

let timer = null;
function msToClose() {
  const step = CFG.intervalMin * 60000;
  return step - (Date.now() % step) + 3000;
}
function loop() {
  timer = setTimeout(function () {
    scanOnce()
      .catch(function (e) { console.error('[scan]', e.message); })
      .then(function () { if (st.running) loop(); });
  }, msToClose());
}
var _fastTimer = null;
var _lastPx = 0;
var _fastFails = 0;
var _busy = false;

function startFastLoop() {
  if (process.env.FAST_MOVE_ENABLED === '0') return;
  if (_fastTimer) return;
  _fastTimer = setInterval(async function () {
    if (_busy) return;
    _busy = true;
    try {
      const m = require('./market');
      if (!m.fastPrice) return;
      const px = await m.fastPrice();
      if (!px) {
        _fastFails++;
        if (_fastFails === 5) {
          CFG.intervalMin = 6;
          console.log('[scan] fast down - fallback 6 min');
        }
        return;
      }
      if (_fastFails >= 5) {
        CFG.intervalMin = 15;
        console.log('[scan] fast back - normal 15 min');
      }
      _fastFails = 0;
      if (!_lastPx) { _lastPx = px; return; }
      const th = px * Number(process.env.FAST_MOVE_PCT || 0.002);
      const _mv = Math.abs(px - _lastPx); if (_mv < th) return; console.log('[fast] trigger move=' + _mv.toFixed(2) + ' th=' + th.toFixed(2));
      _lastPx = px;
      await scanOnce({ force: false, fast: true });
    } catch (e) {
    } finally {
      _busy = false;
    }
  }, 60000);
}

function start() {
  startFastLoop();
  if (timer) return { ok: true, already: true };
  st.running = true;
  save();
  scanOnce().catch(function (e) { console.error('[scan]', e.message); });
  loop();
  return { ok: true, intervalMin: CFG.intervalMin };
}

function stop() {
  if (_fastTimer) { clearInterval(_fastTimer); _fastTimer = null; }
  st.running = false;
  if (timer) clearInterval(timer);
  timer = null;
  save();
  return { ok: true };
}
function status() {
  return {
    running: st.running,
    lastScan: st.lastScan,
    alertsToday: st.alertsToday,
    maxPerDay: CFG.maxPerDay,
    symbol: st.symbol,
    log: st.log.slice(-20),
    hasTelegram: !!(TOKEN && CHAT)
  };
}

function esc(x) { return String(x || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function buildMsg(out, s, tag) {
  const d = Number(out.decimals) || 2;
  const lvl = s.levelName ? ' Level: ' + esc(String(s.levelName)) + (s.ob ? ' + OB (' + s.ob + ')' : '') + '.' : '';
  return '<b>' + esc(out.symbol) + '</b> ' + esc(s.verdict) + ' ' + esc(String(tag || '')) + '\n\n' +
    '<code>' + fmt(Number(s.entry.low), d) + ' - ' + fmt(Number(s.entry.high), d) + '</code>\n' +
    'SL <code>' + fmt(Number(s.stop_loss), d) + '</code>\n' +
    'TP1 <code>' + fmt(Number(s.tp1), d) + '</code>\n\n' +
    Math.round(Number(s.score || s.confidence) || 0) + '%\n\n' +
  '<b>Reason:</b>\n' + esc(String(s.rationale || '').slice(0, 200)) + '\n\n' + (s.levelName ? 'Level: ' + esc(String(s.levelName)) + (s.ob ? ' + OB (' + s.ob + ')' : '') : '');
}



async function sendTest() {
  const fake = {
    at: Date.now(),
    symbol: 'XAUUSD',
    price: 3582.10,
    decimals: 2,
    mode: 'intraday',
    indicators: { adx: 38, rsi: 57, atr: 12.5, session: 'london', trend: 'bull / flat / flat' },
    signal: {
      verdict: 'SELL',
      confidence: 78,
      entry: { low: 3587.6, high: 3588.3, type: 'limit' },
      stop_loss: 3601.0,
      tp1: 3575.0,
      tp2: 3562.0,
      rr_tp1: 1.5,
      level: 3587.95,
      levelName: 'swing high'
    }
  };
  const _cs = await getCandles('XAUUSD', 'M15', 90).catch(function(){ return []; });
  const png = await makeCard(cardData(fake, _cs));
  await sendPhoto(png, capArmed(fake));
  return { ok: true };
}

module.exports = { start: start, stop: stop, status: status, scanOnce: scanOnce, buildMsg: buildMsg, cardData: cardData, makeCard: makeCard, sendPhoto: sendPhoto, load: load, save: save, sendTest: sendTest };

if (require.main === module) {
  const dry = process.argv.indexOf('--dry') > -1;
  (async function () {
    load();
    try {
      const r = await scanOnce({ dry: dry, force: true });
      console.log(JSON.stringify({
        action: r.action,
        verdict: r.out.signal.verdict,
        score: r.out.signal.score,
        level: r.out.signal.level,
        levelName: r.out.signal.levelName,
        entryType: r.out.signal.entry ? r.out.signal.entry.type : null,
        telegram: !!(TOKEN && CHAT)
      }, null, 2));
    } catch (e) {
      console.error('ERR:', e.message);
    }
    process.exit(0);
  })();
}
