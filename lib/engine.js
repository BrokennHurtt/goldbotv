'use strict';
const { getCandles } = require('./market');
const ind = require('./ind');

const clamp = function (v, a, b) { return Math.min(b, Math.max(a, Number(v))); };
const r = function (v, d) { return Number(Number(v).toFixed(d)); };
function last(a) {
  for (var i = a.length - 1; i >= 0; i--) if (a[i] != null && isFinite(a[i])) return a[i];
  return null;
}

const MODES = {
  scalp:    { entry: 'M5',  ctx: 'M15', bias: 'H1', tp1R: 1.2, tp2R: 2.4, valid: 30,  w: 0.35 },
  intraday: { entry: 'M15', ctx: 'H1',  bias: 'H4', tp1R: 1.0, tp2R: 2.0, valid: 120, w: 0.70 },
  swing:    { entry: 'H1',  ctx: 'H4',  bias: 'H4', tp1R: 2.0, tp2R: 4.0, valid: 480, w: 1.00 }
};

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
function sweep(c, sw, lookback) {
  const n = c.length, from = Math.max(0, n - lookback);
  const lh = sw.highs.length ? sw.highs[sw.highs.length - 1] : null;
  const ll = sw.lows.length ? sw.lows[sw.lows.length - 1] : null;
  let up = false, down = false;
  for (let i = from; i < n; i++) {
    if (lh && c[i].h > lh && c[i].c < lh) up = true;
    if (ll && c[i].l < ll && c[i].c > ll) down = true;
  }
  return { up: up, down: down };
}
function metrics(c) {
  const closes = c.map(function (x) { return x.c; });
  return {
    ema9: r(last(ind.ema(closes, 9)) || 0, 2),
    ema21: r(last(ind.ema(closes, 21)) || 0, 2),
    ema50: r(last(ind.ema(closes, 50)) || 0, 2),
    rsi: r(last(ind.rsi(closes, 14)) || 0, 1),
    adx: r(last(ind.adx(c, 14)) || 0, 1),
    atr: r(last(ind.atr(c, 14)) || 0, 2)
  };
}
function trendLabel(c) {
  const closes = c.map(function (x) { return x.c; });
  const e20 = last(ind.ema(closes, 20));
  const e50 = last(ind.ema(closes, 50));
  const px = closes[closes.length - 1];
  if (!e20 || !e50) return 'flat';
  const d = (e20 - e50) / e50;
  if (d > 0.0008 && px > e20) return 'bull';
  if (d < -0.0008 && px < e20) return 'bear';
  return 'flat';
}
function volRegime(c) {
  const atrs = [];
  for (let i = 14; i < c.length; i++) {
    let s = 0;
    for (let j = i - 13; j <= i; j++) {
      s += Math.max(c[j].h - c[j].l, Math.abs(c[j].h - c[j - 1].c), Math.abs(c[j].l - c[j - 1].c));
    }
    atrs.push(s / 14);
  }
  if (atrs.length < 20) return 'normal';
  const cur = atrs[atrs.length - 1];
  let sum = 0;
  for (let i = atrs.length - 20; i < atrs.length; i++) sum += atrs[i];
  const avg = sum / 20;
  if (!(avg > 0)) return 'normal';
  const ratio = cur / avg;
  if (ratio > 2.2) return 'extreme';
  if (ratio < 0.55) return 'dead';
  return 'normal';
}
function sessionNow(hIn) {
  const h = (hIn != null) ? hIn : new Date().getUTCHours();
  if (h >= 22 || h < 1) return 'late';
  if (h < 8) return 'asia';
  if (h < 13) return 'london';
  if (h < 21) return 'ny';
  return 'late';
}

async function analyzeEngine(symbol, mode, hourUtc) {
  const SYM = (symbol || 'XAUUSD').toUpperCase();
  const M = MODES[mode] || MODES.intraday;
  const pair = await Promise.all([
    getCandles(SYM, M.entry, 200),
    getCandles(SYM, M.ctx, 200),
    getCandles(SYM, M.bias, 200)
  ]);
  const ce = pair[0], cc = pair[1], cb = pair[2];
  if (!ce || ce.length < 40) throw new Error('no ' + M.entry + ' candles');
  if (!cc || cc.length < 40) throw new Error('no ' + M.ctx + ' candles');
  if (!cb || cb.length < 40) throw new Error('no ' + M.bias + ' candles');

  const price = ce[ce.length - 1].c;
  const dec = price > 100 ? 2 : 5;
  const m = metrics(ce);
  const atr = m.atr || price * 0.001;
  const sw = swings(ce, 2, 4);
  const _SMC = require('./smc');
  const fAll = _SMC.fvgs(ce, 20);
  const f = fAll.slice(-3);
  const bos = lastBOS(ce, sw);
  const swp = sweep(ce, sw, 8);
  const sess = sessionNow(hourUtc);
  const vol = volRegime(ce);

  const tE = trendLabel(ce), tC = trendLabel(cc), tB = trendLabel(cb);
  const bull = (tE === 'bull' ? 1 : 0) + (tC === 'bull' ? 1 : 0) + (tB === 'bull' ? 1 : 0);
  const bear = (tE === 'bear' ? 1 : 0) + (tC === 'bear' ? 1 : 0) + (tB === 'bear' ? 1 : 0);

  let dir = null, trendScore = 0, agree = 0;
  if (bull === 3) { dir = 'BUY'; trendScore = 35; agree = 3; }
  else if (bear === 3) { dir = 'SELL'; trendScore = 35; agree = 3; }
  else if (bull === 2 && bull > bear) { dir = 'BUY'; trendScore = 20; agree = 2; }
  else if (bear === 2 && bear > bull) { dir = 'SELL'; trendScore = 20; agree = 2; }

  const trendTxt = tE + ' / ' + tC + ' / ' + tB;
  const macrotxt = 'Trend ' + trendTxt + '. ADX ' + m.adx + ', RSI ' + m.rsi + ', ATR ' + atr + '.';

  function wrap(sig) {
    return {
      at: Date.now(),
      symbol: SYM,
      price: r(price, dec),
      decimals: dec,
      engine: 'engine',
      mode: mode || 'intraday',
      tf: M.entry,
      indicators: {
        ema9: m.ema9, ema21: m.ema21, ema50: m.ema50,
        rsi: m.rsi, adx: m.adx, atr: atr,
        trend: trendTxt, bos: bos, session: sess, volatility: vol,
        sweepHigh: swp.up, sweepLow: swp.down
      },
      signal: sig
    };
  }
  function waitSig(why) {
    return {
      verdict: 'WAIT',
      confidence: Math.round(clamp(15 + trendScore * 0.5, 0, 49)),
      macro: { stance: dir === 'BUY' ? 'bullish' : dir === 'SELL' ? 'bearish' : 'neutral', text: macrotxt },
      entry: { low: 0, high: 0, type: 'limit' },
      stop_loss: 0, tp1: 0, tp2: 0, rr_tp1: 0, rr_tp2: 0,
      pending: null,
      rationale: why,
      invalidation: '',
      valid_minutes: M.valid,
      valid_until: Date.now() + M.valid * 60000,
      engines_agree: false,
      score: 0
    };
  }

  if (!dir) return wrap(waitSig('No 2-of-3 trend alignment (' + trendTxt + ').'));
  if (m.adx < 14) return wrap(waitSig('ADX ' + m.adx + ' below 14 - chopping.'));
  if (sess === 'late') return wrap(waitSig('Late session (21-01 UTC) - thin liquidity.'));
  if (vol === 'extreme') return wrap(waitSig('Volatility extreme - stop too wide.'));
  if (vol === 'dead') return wrap(waitSig('Volatility dead - no range.'));

  let level = null, levelName = '';
  const _dead = function (z) { const after = ce.slice(z.i + 1); if (z.type === 'bull') return after.some(function (k) { return k.c < z.low; }); return after.some(function (k) { return k.c > z.high; }); };
  const cands = [];
  if (dir === 'SELL') {
    f.forEach(function (z) { if (z.type === 'bear' && z.low > price && (z.high - z.low) >= atr * 0.15 && !_dead(z)) cands.push({ p: z.low, n: 'bear FVG' }); });
    if (process.env.BPR === '1') {
      _SMC.bprs(fAll).forEach(function (z) {
        if (z.high > price && Math.abs(z.high - price) < atr * 0.6) cands.push({ p: z.high, n: 'BPR', prio: 1.0 });
      });
    }
    const _obS = _SMC.findOB(ce, 'SELL', price);
    if (_obS && _obS.high > price && Math.abs(_obS.high - price) < atr * 0.6) cands.push({ p: _obS.high, n: 'OB', prio: 0.5 });
  } else {
    f.forEach(function (z) { if (z.type === 'bull' && z.high < price && (z.high - z.low) >= atr * 0.15 && !_dead(z)) cands.push({ p: z.high, n: 'bull FVG' }); });
    if (process.env.BPR === '1') {
      _SMC.bprs(fAll).forEach(function (z) {
        if (z.low < price && Math.abs(z.low - price) < atr * 0.6) cands.push({ p: z.low, n: 'BPR', prio: 1.0 });
      });
    }
    const _obB = _SMC.findOB(ce, 'BUY', price);
    if (_obB && _obB.low < price && Math.abs(_obB.low - price) < atr * 0.6) cands.push({ p: _obB.low, n: 'OB', prio: 0.5 });
  }
  cands.sort(function (a, b) {
    const pa = a.prio || 0, pb = b.prio || 0;
    if (pa !== pb) return pa - pb;
    return Math.abs(a.p - price) - Math.abs(b.p - price);
  });
  const _hasFvg = cands.some(function (c) { return c.n === 'bull FVG' || c.n === 'bear FVG'; });
if (!_hasFvg) return wrap(waitSig('No FVG at price - entry requires FVG.'));
const _fvgC = cands.filter(function (c) { return c.n === 'bull FVG' || c.n === 'bear FVG'; })[0];
const _obC = _SMC.findOB(ce, dir, price);
if (!_obC) return wrap(waitSig('No OB confluence.'));
const _obEdge = dir === 'BUY' ? _obC.high : _obC.low;
if (Math.abs(_obEdge - _fvgC.p) > atr * 0.75) return wrap(waitSig('OB ' + (Math.abs(_obEdge - _fvgC.p) / atr).toFixed(2) + ' ATR from FVG - weak confluence.'));

if (cands.length) { level = cands[0].p; levelName = cands[0].n; }
  if (level == null) return wrap(waitSig('No ' + dir + ' level in range.'));

  const dist = Math.abs(price - level);
  if (dist > atr * 1.2) return wrap(waitSig('Nearest ' + levelName + ' ' + (dist / atr).toFixed(2) + ' ATR away.'));

  let momScore = 0;
  if (dir === 'BUY') {
    if (m.ema9 > m.ema21) momScore += 10;
    if (m.rsi >= 45 && m.rsi <= 70) momScore += 10;
    else if (m.rsi > 70) momScore += 3;
    else if (m.rsi >= 35) momScore += 6;
  } else {
    if (m.ema9 < m.ema21) momScore += 10;
    if (m.rsi >= 30 && m.rsi <= 55) momScore += 10;
    else if (m.rsi < 30) momScore += 3;
    else if (m.rsi <= 65) momScore += 6;
  }

  let stScore = 10;
  if ((dir === 'BUY' && bos === 'up') || (dir === 'SELL' && bos === 'down')) stScore += 10;
  if (dir === 'BUY' && swp.down) stScore += 5;
  if (dir === 'SELL' && swp.up) stScore += 5;

  let regScore = 0;
  if (m.adx >= 25) regScore += 10; else if (m.adx >= 22) regScore += 6;
  if (sess === 'london' || sess === 'ny') regScore += 5; else regScore += 3;
  if (vol === 'normal') regScore += 5;

  const score = Math.round(trendScore + momScore + stScore + regScore);
  if (score < 60) return wrap(waitSig('Score ' + score + '/100 below 60.'));

  const half = atr * M.w * 0.22;
  const el = level - half, eh = level + half;
  const mid = level;
  let sl;
  if (dir === 'BUY') {
    const below = sw.lows.filter(function (p) { return p < el; });
    const base = below.length ? Math.max.apply(null, below) : el - atr;
    sl = base - atr * 0.15;
    let d = mid - sl;
    if (d < atr * 0.6) sl = mid - atr * 0.6;
    if (d > atr * 1.5) sl = mid - atr * 1.5;
  } else {
    const above = sw.highs.filter(function (p) { return p > eh; });
    const base = above.length ? Math.min.apply(null, above) : eh + atr;
    sl = base + atr * 0.15;
    let d = sl - mid;
    if (d < atr * 0.6) sl = mid + atr * 0.6;
    if (d > atr * 1.5) sl = mid + atr * 1.5;
  }
  const risk = Math.abs(mid - sl);
  if (!(risk > 0)) return wrap(waitSig('Invalid stop.'));

  const sdir = dir === 'BUY' ? 1 : -1;
  const tp1 = mid + sdir * risk * M.tp1R;
  const tp2 = mid + sdir * risk * M.tp2R;

  const notes = [
    'Trend ' + trendTxt + ' - ' + agree + '/3 aligned.',
    'Momentum EMA9 ' + (dir === 'BUY' ? (m.ema9 > m.ema21 ? 'above' : 'below') : (m.ema9 < m.ema21 ? 'below' : 'above')) + ' EMA21, RSI ' + m.rsi + '.',
    'Structure ' + bos + ', ' + levelName + ' at ' + r(level, dec) + '.' + (swp.up || swp.down ? ' Liquidity swept.' : ''),
    'Regime ADX ' + m.adx + ', ' + sess + ', volatility ' + vol + '.',
    'Score ' + score + '/100.'
  ];

  return wrap({
    verdict: dir,
    confidence: Math.round(clamp(score, 50, 95)),
    macro: { stance: dir === 'BUY' ? 'bullish' : 'bearish', text: macrotxt },
    entry: { low: r(el, dec), high: r(eh, dec), type: dist <= atr * 0.25 ? 'market' : 'limit' },
    stop_loss: r(sl, dec),
    tp1: r(tp1, dec),
    tp2: r(tp2, dec),
    rr_tp1: M.tp1R,
    rr_tp2: M.tp2R,
    pending: null,
    rationale: notes.join(' '),
    invalidation: dir === 'BUY' ? ('Close below ' + r(sl, dec) + ' kills it.') : ('Close above ' + r(sl, dec) + ' kills it.'),
    valid_minutes: M.valid,
    valid_until: Date.now() + M.valid * 60000,
    engines_agree: agree === 3,
    level: r(level, dec),
    levelName: levelName,
    ob: r(_obEdge, dec),
    score: score,
    notes: notes
  });
}

module.exports = { analyzeEngine: analyzeEngine, MODES: MODES };
