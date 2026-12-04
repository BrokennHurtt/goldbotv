'use strict';
const { getCandles } = require('./market');
const ind = require('./ind');

const clamp = function (v, a, b) { return Math.min(b, Math.max(a, Number(v))); };
const r = function (v, d) { return Number(Number(v).toFixed(d)); };
function last(arr) {
  for (var i = arr.length - 1; i >= 0; i--) {
    if (arr[i] != null && isFinite(arr[i])) return arr[i];
  }
  return null;
}
function bprs(f) {
  const out = [];
  const bulls = f.filter(function (z) { return z.type === 'bull'; });
  const bears = f.filter(function (z) { return z.type === 'bear'; });
  bulls.forEach(function (b) {
    bears.forEach(function (s) {
      const lo = Math.max(b.low, s.low);
      const hi = Math.min(b.high, s.high);
      if (lo < hi) out.push({ type: 'bpr', low: lo, high: hi });
    });
  });
  return out;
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
function lastBOS(c, sw) {
  const lc = c[c.length - 1];
  if (sw.highs.length && lc.c > sw.highs[sw.highs.length - 1]) return 'up';
  if (sw.lows.length && lc.c < sw.lows[sw.lows.length - 1]) return 'down';
  return 'none';
}
function metrics(c) {
  const closes = c.map(function (x) { return x.c; });
  const m = ind.macd(closes);
  return {
    ema20: r(last(ind.ema(closes, 20)) || 0, 2),
    ema50: r(last(ind.ema(closes, 50)) || 0, 2),
    rsi: r(last(ind.rsi(closes, 14)) || 0, 1),
    macd: r(last(m.line) || 0, 2),
    signal: r(last(m.signal) || 0, 2),
    adx: r(last(ind.adx(c, 14)) || 0, 1),
    atr: r(last(ind.atr(c, 14)) || 0, 2)
  };
}

async function analyzeFree(symbol, tf) {
  const SYM = (symbol || 'XAUUSD').toUpperCase();
  const TF = (tf || 'M15').toUpperCase();
  const pair = await Promise.all([
    getCandles(SYM, TF, 200),
    getCandles(SYM, 'H1', 200)
  ]);
  const c = pair[0], h1 = pair[1];
  if (!c || c.length < 30) throw new Error('not enough candles for ' + TF);
  if (!h1 || h1.length < 30) throw new Error('not enough H1 candles');

  const price = c[c.length - 1].c;
  const dec = price > 100 ? 2 : 5;
  const m = metrics(c);
  const m1 = metrics(h1);
  const atr = m.atr || price * 0.001;
  const sw = swings(c, 2, 4);
  const f = fvgs(c, 3);
  const bos = lastBOS(c, sw);

  const lastPx = (c && c.length) ? Number(c[c.length - 1].c) : NaN;
  let bias = 'neutral';
  if (m1.ema20 > m1.ema50 && lastPx > m1.ema20) bias = 'bullish';
  else if (m1.ema20 < m1.ema50 && lastPx < m1.ema20) bias = 'bearish';
  let flipNote = '';
  if (String(process.env.FAST_FLIP || '') === '1' && bias === 'neutral' && m1 && m1.atr > 0) {
    const gap = m1.ema20 - lastPx;
    if (gap > 1.5 * m1.atr) { bias = 'bearish'; flipNote = ' [FAST FLIP]'; }
    else if (gap < -1.5 * m1.atr) { bias = 'bullish'; flipNote = ' [FAST FLIP]'; }
  }

  const macrotxt = 'H1 px ' + lastPx + ' | EMA20 ' + m1.ema20 + ' vs EMA50 ' + m1.ema50 + ' -> ' + bias + flipNote +
    '. ADX ' + m1.adx + ', RSI ' + m1.rsi + ', ATR ' + Math.round(m1.atr * 100) / 100 + '.';

  function wrap(sig) {
    return {
      at: Date.now(),
      symbol: SYM,
      price: r(price, dec),
      decimals: dec,
      engine: 'free',
      source: 'free',
      tf: TF,
      indicators: { adx: m.adx, rsi: m.rsi, atr: atr, ema20: m.ema20, ema50: m.ema50, bos: bos },
      signal: sig
    };
  }

  const VM = { M5: 30, M15: 90, M30: 120, H1: 180, H4: 180 }[TF] || 90;
  const MIN_CONF = Number(process.env.MIN_CONF || 50);

  function waitSig(pending, why, inv, conf) {
    const base = conf != null ? conf : (25 + (m.adx > 20 ? 12 : 0) + (bias !== 'neutral' ? 8 : 0));
    return {
      verdict: 'WAIT',
      confidence: Math.round(clamp(base, 0, 100)),
      macro: { stance: bias, text: macrotxt },
      entry: { low: 0, high: 0, type: 'limit' },
      stop_loss: 0, tp1: 0, tp2: 0, rr_tp1: 0, rr_tp2: 0,
      pending: pending || null,
      rationale: why,
      invalidation: inv || '',
      valid_minutes: VM,
      valid_until: Date.now() + VM * 60000,
      engines_agree: false
    };
  }

  if (!(atr > 0)) return wrap(waitSig(null, 'ATR unavailable - no reliable stop.', 'ATR returning above zero'));
  if (m.adx < 20) {
    return wrap(waitSig(null, 'ADX ' + m.adx + ' is below 20 - the tape is chopping, no edge.', 'ADX rising above 22'));
  }

  const dir = bias === 'bearish' ? 'SELL' : (bias === 'bullish' ? 'BUY' : 'NONE');
  if (dir === 'NONE') {
    return wrap(waitSig(null, 'H1 bias is neutral - no directional edge on ' + TF + '.', 'H1 EMA20 crossing EMA50'));
  }

  let level = null, levelName = '';
  const cands = [];
  if (dir === 'SELL') {
    sw.highs.forEach(function (p) { if (p > price) cands.push({ p: p, name: 'swing high' }); });
    f.forEach(function (z) { if (z.type === 'bear' && z.low > price) cands.push({ p: z.low, name: 'bear FVG' }); });
    [m.ema20, m.ema50].forEach(function (p) { if (p > price) cands.push({ p: p, name: 'EMA' }); });
  } else {
    sw.lows.forEach(function (p) { if (p < price) cands.push({ p: p, name: 'swing low' }); });
    f.forEach(function (z) { if (z.type === 'bull' && z.high < price) cands.push({ p: z.high, name: 'bull FVG' }); });
    [m.ema20, m.ema50].forEach(function (p) { if (p < price) cands.push({ p: p, name: 'EMA' }); });
  }
    if (process.env.BPR === '1') {
    bprs(f).forEach(function (z) {
      if (dir === 'SELL' && z.high > price) cands.push({ p: z.high, name: 'BPR', prio: -1 });
      if (dir === 'BUY' && z.low < price) cands.push({ p: z.low, name: 'BPR', prio: -1 });
    });
  }

cands.sort(function (a, b) { var pa = a.prio || 0, pb = b.prio || 0; if (pa !== pb) return pa - pb; return Math.abs(a.p - price) - Math.abs(b.p - price); });
  if (cands.length) { level = cands[0].p; levelName = cands[0].name; }

  if (level == null) {
    return wrap(waitSig(null, 'No ' + dir + ' level below or above price - nothing to trade against.', 'Price forming a new swing'));
  }

  const dist = Math.abs(price - level);
  if (dist > atr * 2.5) {
    return wrap(waitSig(null,
      'Nearest ' + levelName + ' at ' + r(level, dec) + ' is ' + (dist / atr).toFixed(1) + ' ATR away - too far to chase.',
      'Price returning toward ' + r(level, dec)));
  }

  const half = atr * 0.15;
  const el = level - half, eh = level + half;
  const mid = level;
  const sdir = dir === 'BUY' ? 1 : -1;
  const SL_ATR = Number(process.env.SL_ATR || 1.0);
  const TP1_ATR = Number(process.env.TP1_ATR || 2.0);
  const TP2_ATR = Number(process.env.TP2_ATR || 4.0);
  const sl = mid - sdir * atr * SL_ATR;
  const risk = Math.abs(mid - sl);
  if (!(risk > 0)) return wrap(waitSig(null, 'Invalid stop distance - skipping.', 'ATR normalising'));
  const tp1 = mid + sdir * atr * TP1_ATR;
  const tp2 = mid + sdir * atr * TP2_ATR;

  const tfAgree = dir === 'BUY' ? (m.ema20 > m.ema50) : (m.ema20 < m.ema50);
  const rsiOk = dir === 'BUY' ? (m.rsi >= 40 && m.rsi <= 70) : (m.rsi >= 30 && m.rsi <= 60);
  let conf = 40 * Math.min(m.adx / 40, 1) + 20 * (rsiOk ? 1 : 0.4) + (tfAgree ? 40 : 22);
  conf = Math.round(clamp(conf, 45, 95));

  const why = 'ADX ' + m.adx + ', H1 ' + bias + '. Price ' + (dist / atr).toFixed(2) +
    ' ATR from ' + levelName + ' ' + r(level, dec) + '. RSI ' + m.rsi + '.';
  const inv = dir === 'BUY'
    ? ('Close below ' + r(sl, dec) + ' kills the setup.')
    : ('Close above ' + r(sl, dec) + ' kills the setup.');

  if (conf < MIN_CONF) {
    return wrap(waitSig(null, 'Confidence ' + conf + ' is below ' + MIN_CONF + ' - wait for a cleaner setup.', 'Confidence rising above ' + MIN_CONF, conf));
  }

  if (dist <= atr * 0.3) {
    return wrap({
      verdict: dir,
      confidence: conf,
      macro: { stance: bias, text: macrotxt },
      entry: { low: r(el, dec), high: r(eh, dec), type: 'market' },
      stop_loss: r(sl, dec),
      tp1: r(tp1, dec),
      tp2: r(tp2, dec),
      rr_tp1: Number((TP1_ATR / SL_ATR).toFixed(2)),
      rr_tp2: Number((TP2_ATR / SL_ATR).toFixed(2)),
      pending: null,
      rationale: why,
      invalidation: inv,
      valid_minutes: VM,
      valid_until: Date.now() + VM * 60000,
      engines_agree: tfAgree
    });
  }

  return wrap(waitSig({
    side: dir === 'BUY' ? 'BUY_LIMIT' : 'SELL_LIMIT',
    entry_low: r(el, dec),
    entry_high: r(eh, dec),
    stop_loss: r(sl, dec),
    tp1: r(tp1, dec),
    tp2: r(tp2, dec),
    rr_tp1: Number((TP1_ATR / SL_ATR).toFixed(2)),
    trigger: 'Wait for price to reach ' + r(level, dec) + ' (' + levelName + ') then a rejection candle.',
    valid_minutes: VM
  }, why, inv, conf));
}

module.exports = { analyzeFree: analyzeFree };