'use strict';
const { getCandles } = require('./market');
const ind = require('./ind');
const CANDLE_SPAN_MS = { M5: 300000, M15: 900000, H1: 3600000, H4: 14400000 };

const clamp = function (v, a, b) { return Math.min(b, Math.max(a, Number(v))); };
const r = function (v, d) { return Number(Number(v).toFixed(d)); };
function last(a) {
  for (var i = a.length - 1; i >= 0; i--) if (a[i] != null && isFinite(a[i])) return a[i];
  return null;
}

const MODES = {
  scalp:    { entry: 'M5',  ctx: 'M15', bias: 'H1', tp1R: 1.2, tp2R: 2.4, valid: 30,  w: 0.35 },
  intraday: { entry: 'M15', ctx: 'H1',  bias: 'H4', tp1R: 1.2, tp2R: 2.0, valid: 120, w: 0.70 },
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

function describeZone(bars, { low, high, index, side }, span, includeFormation = true) {
  let touched = false;
  let firstInvalidation = null;
  for (let i = index + 1; i < bars.length; i++) {
    const candle = bars[i];
    if (candle.l <= high && candle.h >= low) touched = true;
    if (!firstInvalidation && (side === 'bull' ? candle.c < low : candle.c > high))
      firstInvalidation = candle;
  }
  return { low, high, side, confirmed_at_ms: bars[index].t * 1000 + span,
    formation_candles: includeFormation ? bars.slice(index - 2, index + 1) : null,
    valid: firstInvalidation === null, touched, first_invalidation_candle: firstInvalidation };
}

async function analyzeEngine(symbol, mode, hourUtc, onWait) {
  const SYM = (symbol || 'XAUUSD').toUpperCase();
  const M = MODES[mode] || MODES.intraday;
  const scanAt = Date.now();
  const pair = await Promise.all([
    getCandles(SYM, M.entry, 200),
    getCandles(SYM, M.ctx, 200),
    getCandles(SYM, M.bias, 200)
  ]);
  const [ce, cc, cb] = [M.entry, M.ctx, M.bias].map((tf, i) => {
    const span = CANDLE_SPAN_MS[tf];
    return pair[i]?.filter(candle => Number.isFinite(candle?.t) &&
      candle.t > 0 && candle.t * 1000 + span <= scanAt);
  });
  if (!ce || ce.length < 40) throw new Error('no ' + M.entry + ' candles');
  if (!cc || cc.length < 40) throw new Error('no ' + M.ctx + ' candles');
  if (!cb || cb.length < 40) throw new Error('no ' + M.bias + ' candles');

  const price = ce[ce.length - 1].c;
  const dec = price > 100 ? 2 : 5;
  const m = metrics(ce);
  const atr = m.atr || 0;
  const sw = swings(ce, 2, 4);
  const _SMC = require('./smc');
  const f = _SMC.fvgs(ce, 3);
  const bos = lastBOS(ce, sw);
  const swp = sweep(ce, sw, 8);
  const sess = sessionNow(hourUtc);
  const vol = volRegime(ce);

  const tE = trendLabel(ce), tC = trendLabel(cc), tB = trendLabel(cb);
  const bull = (tE === 'bull' ? 1 : 0) + (tC === 'bull' ? 1 : 0);
  const bear = (tE === 'bear' ? 1 : 0) + (tC === 'bear' ? 1 : 0);

  let dir = null, trendScore = 0, agree = 0;
  if (bull === 2) { dir = 'BUY'; trendScore = 35; agree = 2; }
  else if (bear === 2) { dir = 'SELL'; trendScore = 35; agree = 2; }

  const trendTxt = tE + ' / ' + tC + ' / ' + tB;
  const macrotxt = 'Trend ' + trendTxt + '. ADX ' + m.adx + ', RSI ' + m.rsi + ', ATR ' + atr + '.';

  function wrap(sig, selection) {
    const result = {
      at: Date.now(),
      symbol: SYM,
      price: r(price, dec),
      decimals: dec,
      engine: 'engine',
      strategy: 'FVG-06',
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
    if (process.env.GOLDBOT_DIAGNOSTICS === '1') {
      result.candleEvidence = [ce, cc, cb].map((bars, i) => ({
        tf: [M.entry, M.ctx, M.bias][i], provider: pair[i].provider,
        first: bars[0]?.t, last: bars.at(-1)?.t, count: bars.length
      }));
    }
    const resolved = sig.verdict === 'WAIT' && onWait
      ? onWait(result, ce, cc, capture => { selection = capture; })
      : result;
    Object.defineProperty(resolved, 'closedEntryEnd', {
      value: ce.at(-1).t * 1000 + CANDLE_SPAN_MS[M.entry]
    });
    if (selection && resolved.signal.verdict !== 'WAIT') {
      Object.defineProperty(resolved, 'signalEvidence', { value: () => {
        const { kind, zone, parents, risk } = selection();
        const span = CANDLE_SPAN_MS[M.entry];
        const selected = describeZone(ce, zone, span, kind !== 'BPR');
        if (parents) selected.parent_fvgs = parents.map(parent => describeZone(ce, parent, span));
        return {
          decision_at: new Date(scanAt).toISOString(),
          inputs: { candle_time_unit: 'unix_seconds_open',
            frames: [ce, cc, cb].map((bars, i) => ({
              timeframe: [M.entry, M.ctx, M.bias][i], provider: pair[i]?.provider ?? null,
              source_symbol: pair[i]?.sourceSymbol ?? null, candles: bars
            })) },
          setup_evidence: { kind, ...selected },
          risk_evidence: { atr, ...risk }
        };
      } });
    }
    return resolved;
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

  if (!(atr > 0)) return wrap(waitSig('ATR zero - invalid data.'));
  if (!dir) return wrap(waitSig('No 2-of-2 alignment M15/H1 (' + tE + ' / ' + tC + ').'));
  if (m.adx < 14) return wrap(waitSig('ADX ' + m.adx + ' below 14 - chopping.'));
  // late session allowed (24h mode)
  if (vol === 'extreme') return wrap(waitSig('Volatility extreme - stop too wide.'));
  if (vol === 'dead') return wrap(waitSig('Volatility dead - no range.'));

  const eligible = f.filter(z => (z.high - z.low) >= atr * 0.10 &&
    (dir === 'BUY' ? z.type === 'bull' && z.high < price : z.type === 'bear' && z.low > price) &&
    !ce.slice(z.i + 1).some(b => dir === 'BUY' ? b.c < z.low : b.c > z.high));
  const candidates = eligible
    .map(z => dir === 'BUY' ? z.high : z.low)
    .sort((a, b) => Math.abs(a - price) - Math.abs(b - price));
  const level = candidates[0];
  const levelName = dir === 'BUY' ? 'bull FVG' : 'bear FVG';
  if (level == null) return wrap(waitSig('No ' + dir + ' level in range.'));

  const dist = Math.abs(price - level);
  if (dist > atr * 0.6) return wrap(waitSig('Nearest ' + levelName + ' ' + (dist / atr).toFixed(2) + ' ATR away.'));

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
  let sl, anchor, anchorKind;
  if (dir === 'BUY') {
    const below = sw.lows.filter(function (p) { return p < el; });
    const base = below.length ? Math.max.apply(null, below) : el - atr;
    anchor = base;
    anchorKind = below.length ? 'swing_low' : 'entry_low_minus_atr';
    sl = base - atr * 0.15;
    let d = mid - sl;
    if (d < atr * 0.6) sl = mid - atr * 0.6;
    if (d > atr * 1.5) sl = mid - atr * 1.5;
  } else {
    const above = sw.highs.filter(function (p) { return p > eh; });
    const base = above.length ? Math.min.apply(null, above) : eh + atr;
    anchor = base;
    anchorKind = above.length ? 'swing_high' : 'entry_high_plus_atr';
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
    'Trend ' + tE + ' / ' + tC + ' - ' + agree + '/2 aligned (H4 ' + tB + ').',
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
    engines_agree: agree === 2,
    level: r(level, dec),
    levelName: levelName,
    ob: null,
    score: score,
    notes: notes
  }, () => {
    const zone = eligible.find(z => (dir === 'BUY' ? z.high : z.low) === level);
    return { kind: 'FVG-06', zone: { low: zone.low, high: zone.high, index: zone.i, side: zone.type },
      risk: { sl_anchor: anchor, sl_anchor_kind: anchorKind,
        unclamped_sl: anchor - sdir * atr * 0.15, raw_entry: { low: el, high: eh },
        raw_sl: sl, raw_tp1: tp1, rr_tp1: M.tp1R } };
  });
}


module.exports = { analyzeEngine: analyzeEngine, MODES: MODES };
