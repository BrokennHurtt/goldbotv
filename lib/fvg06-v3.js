'use strict';

const { ema } = require('./ind');
const { fvgs } = require('./smc');

// Runtime projection of the frozen V3 B/R1 research rules.
// Offline tests compare the independently archived implementation with this module.
const order = ['MSS', 'BPR'];
const mid = zone => (zone.lo + zone.hi) / 2;
const overlap = (a, b) => a.lo <= b.hi && b.lo <= a.hi;
const overlaps = overlap;
const priceRange = candle => ({ lo: candle.l, hi: candle.h });
const edge = (zone, side) => side === 1 ? zone.hi : zone.lo;
const far = (zone, side) => side === 1 ? zone.lo : zone.hi;
const beyond = (value, level, side) => (value - level) * side > 0;

function swings(bars) {
  const highs = [], lows = [];
  for (let i = 2; i < bars.length - 2; i++) {
    const b = bars[i], neighbors = [bars[i - 2], bars[i - 1], bars[i + 1], bars[i + 2]];
    if (neighbors.every(n => b.h >= n.h)) highs.push({ i, price: b.h, confirmed: i + 2 });
    if (neighbors.every(n => b.l <= n.l)) lows.push({ i, price: b.l, confirmed: i + 2 });
  }
  return { highs, lows };
}

function trend(bars) {
  const closes = bars.map(b => b.c);
  const fast = ema(closes, 20).at(-1), slow = ema(closes, 50).at(-1);
  const price = closes.at(-1), spread = (fast - slow) / slow;
  if (spread > .0008 && price > fast) return 1;
  if (spread < -.0008 && price < fast) return -1;
  return 0;
}

function directionalPivot(pivots, side, i) {
  return (side === 1 ? pivots.highs : pivots.lows).findLast(p => p.confirmed < i);
}


function createsBreak(bars, pivots, i, side) {
  const pivot = directionalPivot(pivots, side, i);
  return pivot && beyond(bars[i].c, pivot.price, side) && !beyond(bars[i - 1].c, pivot.price, side);
}

function gapAt(bars, i, side, volatility) {
  const a = bars[i - 2], b = bars[i];
  const zone = side === 1 ? { lo: a.h, hi: b.l } : { lo: b.h, hi: a.l };
  return zone.hi - zone.lo >= volatility * .10 ? zone : null;
}


function firstInvalidation(bars, zone, side, from, to) {
  for (let j = from; j < to; j++) if (beyond(bars[j].c, far(zone, side), -side)) return j;
  return -1;
}

function qualifiesRetest(bars, zone, side, formed, volatility) {
  const lastIndex = bars.length - 1;
  const b = bars[lastIndex];
  const level = edge(zone, side);
  return formed < lastIndex && overlaps(priceRange(b), zone) &&
    beyond(b.c, level, side) && beyond(b.c, b.o, side) &&
    Math.abs(level - b.c) <= .8 * volatility &&
    firstInvalidation(bars, zone, side, formed + 1, lastIndex) === -1;
}

function createCandidate(setup, side, zone, formed, volatility, price, h1Trend, invalidation = far(zone, side)) {
  const level = edge(zone, side);
  const half = volatility * .70 * .22;
  return { setup, side, zone, formed, invalidation, level,
    lo: Number((level - half).toFixed(2)), hi: Number((level + half).toFixed(2)),
    quality: quality(level, price, volatility, side, h1Trend) };
}

function quality(level, price, volatility, side, h1Trend) {
  return Math.round(60 + 25 * Math.max(0, 1 - Math.abs(level - price) / (.8 * volatility)) +
    (side === h1Trend ? 10 : 0));
}


function crossedFar(zone, candle) {
  return zone.type === 'bull' ? candle.c < zone.low : candle.c > zone.high;
}

function detectBpr(bars, volatility, h1Trend) {
  if (!(volatility > 0) || bars.length < 3) return [];
  const gaps = fvgs(bars, 20);
  const last = bars.at(-1), lastIndex = bars.length - 1;
  const active = gaps.filter(g => !bars.slice(g.i+1).some(b => crossedFar(g,b)));
  const bull = active.filter(g=>g.type==='bull'), bear = active.filter(g=>g.type==='bear');
  const found = [];
  for (const b of bull) for (const s of bear) {
    if (Math.abs(b.i-s.i)>10) continue;
    const zone = { lo:Math.max(b.low,s.low), hi:Math.min(b.high,s.high) };
    const formed=Math.max(b.i,s.i), side=b.i>s.i?1:-1;
    if (!(zone.hi>zone.lo) || formed>=lastIndex || formed<lastIndex-24) continue;
    const past=bars.slice(formed+1,lastIndex);
    // Before the retest, a close past the overlap invalidates it, and the overlap must have left the zone.
    if (past.some(c => side===1?c.c<zone.lo:c.c>zone.hi)) continue;
    if (!past.some(c => side===1?c.c>zone.hi:c.c<zone.lo)) continue;
    if (!overlap({lo:last.l,hi:last.h},zone)) continue;
    if (!(side===1?last.c>zone.hi&&last.c>last.o:last.c<zone.lo&&last.c<last.o)) continue;
    // Historical Goldbot used the lower edge for buys and the upper edge for sells.
    const level=side===1?zone.lo:zone.hi;
    if (Math.abs(last.c-level)>=.6*volatility) continue;
    const half=volatility*.70*.22;
    found.push({ setup:'BPR', side, zone, formed, formedAt:bars[formed].t*1000+900000,
      parentBull:b.i, parentBear:s.i, invalidation:side===1?zone.lo:zone.hi, level,
      lo:Number((level-half).toFixed(2)),hi:Number((level+half).toFixed(2)),
      quality:quality(level,last.c,volatility,side,h1Trend) });
  }
  return found;
}

function chooseAlternatives(candidates) {
  const sorted = candidates.slice().sort((a,b)=>b.quality-a.quality ||
    order.indexOf(a.setup)-order.indexOf(b.setup) || b.formed-a.formed || b.side-a.side || a.level-b.level);
  const unique = [];
  for (const c of sorted) {
    if (!unique.some(x=>x.side===c.side&&overlap(x.zone,c.zone))) unique.push(c);
  }
  const best = unique[0], opponent = best && unique.find(c=>c.side!==best.side);
  const conflict = Boolean(opponent && best.quality-opponent.quality<5);
  return { winner:conflict?null:best??null, unique, deduplicated:sorted.length-unique.length, conflict };
}


function detectMss(bars, volatility, h1Trend, pivots) {
  const found = [];
  if (!h1Trend) return found;
  const side = h1Trend;
  const lastIndex = bars.length - 1;
  const price = bars[lastIndex].c;
  function add(setup, direction, zone, formed) {
    if (zone && qualifiesRetest(bars, zone, direction, formed, volatility)) {
      found.push(createCandidate(setup, direction, zone, formed, volatility, price, h1Trend));
    }
  }
  for (let i = Math.max(8, lastIndex - 24); i < lastIndex; i++) {
    const move = (bars[i].c - bars[i].o) * side;
    const brk = createsBreak(bars, pivots, i, side);

    if (side === h1Trend && brk && move >= .5 * volatility) {
      const points = (side === 1 ? pivots.highs : pivots.lows).filter(p => p.confirmed < i);
      const previous = points.at(-2), recent = points.at(-1);
      if (previous && beyond(previous.price, recent.price, side)) {
        add('MSS', side, gapAt(bars, i + 1, side, volatility), i + 1);
      }
    }
  }

  return found;
}

function applyFallbackRisk(candidate, atr, pivots) {
  const { side, lo, hi, invalidation } = candidate;
  const entry = (lo + hi) / 2;
  if (!(atr > 0 && hi >= lo && entry > 0 && [1, -1].includes(side))) return null;
  const zoneBoundary = side === 1 ? lo : hi;
    const last = (side === 1 ? pivots.lows : pivots.highs).slice(-4).map(p => p.price)
      .filter(price => (zoneBoundary - price) * side > 0);
    const pivot = last.length ? (side === 1 ? Math.max(...last) : Math.min(...last)) : zoneBoundary - side * atr;
    const pivotRisk = (entry - pivot) * side + .15 * atr;
    const stop = entry - side * Math.min(1.5 * atr, Math.max(.6 * atr, pivotRisk));
  const risk = (entry - stop) * side;
  if (!(stop > 0 && risk > 0 && (zoneBoundary - stop) * side > 0 &&
    (invalidation - stop) * side >= -1e-9)) return null;
  const tp = entry + side * 1.1 * risk;
  if (!(tp > 0 && (tp - (side === 1 ? hi : lo)) * side > 0)) return null;
  return { sl: stop, tp, entry, pivot, hasPivot: last.length > 0, pivotRisk };
}

function fallback(out, bars, context, captureEvidence, obAdmission) {
  if (out.signal.verdict !== 'WAIT') return out;
  const volatility = out.indicators.atr;
  if (!(volatility > 0)) return out;
  const h1Trend = trend(context);
  const pivots = swings(bars);
  const mss = bars.length >= 50 && context.length >= 50
    ? detectMss(bars, volatility, h1Trend, pivots) : [];
  const bpr = detectBpr(bars, volatility, h1Trend);
  let candidate;
  let risk;
  if (typeof obAdmission?.verify === 'function' && out.tf === 'M15' && out.symbol === 'XAUUSD') {
    // Existing order admission remains the responsibility of the live scanner.
    candidate = chooseAlternatives(mss).winner;
    risk = candidate && applyFallbackRisk(candidate, volatility, pivots);
    if (!risk) {
      const setup = require('./ob-choch-mss').decision(bars, h1Trend, out.at, obAdmission.continuity);
      if (setup && obAdmission.verify(setup) === true) return presentOb(out, bars, setup, captureEvidence);
      candidate = chooseAlternatives(bpr).winner;
      risk = candidate && applyFallbackRisk(candidate, volatility, pivots);
    }
  } else {
    candidate = chooseAlternatives([...mss, ...bpr]).winner;
    risk = candidate && applyFallbackRisk(candidate, volatility, pivots);
  }
  if (!risk) return out;
  const { setup, side, quality, lo, hi, level } = candidate;
  captureEvidence?.(() => {
    const parents = setup === 'BPR' ? [
      { low: bars[candidate.parentBull - 2].h, high: bars[candidate.parentBull].l,
        index: candidate.parentBull, side: 'bull' },
      { low: bars[candidate.parentBear].h, high: bars[candidate.parentBear - 2].l,
        index: candidate.parentBear, side: 'bear' }
    ] : undefined;
    return { kind: setup === 'MSS' ? 'MSS + FVG' : setup,
      zone: { low: candidate.zone.lo, high: candidate.zone.hi, index: candidate.formed,
        side: side === 1 ? 'bull' : 'bear' }, parents,
      risk: { sl_anchor: risk.pivot, sl_anchor_kind: risk.hasPivot
        ? (side === 1 ? 'swing_low' : 'swing_high') : 'entry_boundary_plus_directional_atr',
      unclamped_sl: risk.entry - side * risk.pivotRisk, raw_entry: { low: lo, high: hi },
      raw_sl: risk.sl, raw_tp1: risk.tp, rr_tp1: 1.1 } };
  });
  return { ...out, signal: { ...out.signal, verdict: side === 1 ? 'BUY' : 'SELL',
    entry: { low: lo, high: hi, type: 'limit' }, stop_loss: risk.sl, tp1: risk.tp, tp2: 0,
    rr_tp1: 1.1, confidence: quality, score: quality, level, levelName: setup + ' research',
    valid_minutes: 120, rationale: setup + ' closed-candle fallback setup' } };
}

function presentOb(out, bars, setup, captureEvidence) {
  const name = 'OB-CHoCH-MSS';
  const side = setup.side === 1 ? 'bull' : 'bear';
  const entry = { low: setup.entry, high: setup.entry, type: 'limit' };
  captureEvidence?.(() => ({
    kind: name,
    zone: { ...setup.zone, index: bars.findIndex(bar => bar.t * 1000 === setup.zone.at), side },
    structure: { choch_at: setup.chochAt, choch_level: setup.chochLevel, mss_at: setup.mssAt, mss_level: setup.mssLevel,
      pivot_at: setup.pivotAt, trigger_id: setup.triggerId, displacement_atr: setup.displacement,
      sweep: setup.sweep },
    risk: { atr: setup.atr, raw_entry: { low: setup.entry, high: setup.entry },
      raw_sl: setup.sl, raw_tp1: setup.tp1, rr_tp1: 1.2 }
  }));
  const { tp2, rr_tp2, ...waiting } = out.signal;
  return { ...out, signal: { ...waiting, verdict: side === 'bull' ? 'BUY' : 'SELL',
    entry, stop_loss: setup.sl, tp1: setup.tp1, rr_tp1: 1.2,
    level: setup.entry, levelName: name, valid_minutes: 120,
    valid_until: setup.mssAt + 7200000, obSetup: setup,
    rationale: 'Confirmed M15 CHoCH and distinct displaced MSS with aligned H1 direction.' } };
}

module.exports = { fallback };
