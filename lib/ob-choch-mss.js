'use strict';

// Original C from the frozen 2026 replay. Pivot and confirmation rules are causal.
const BAR = 900000;
const closeThrough = (value, level, side) => (value - level) * side > 0;
const direction = bar => Math.sign(bar.c - bar.o);
function priorAtr(bars, i) {
  if (i < 15) return null;
  let sum = 0;
  for (let k = i - 14; k < i; k++) {
    const b = bars[k], previous = bars[k - 1].c;
    sum += Math.max(b.h-b.l, Math.abs(b.h-previous), Math.abs(b.l-previous));
  }
  return sum / 14 || null;
}

function structureStream() {
  const highs = [], lows = [], sweeps = [];
  let bias = 0, protective, resetAt = -1, arm = null;

  function update(bars) {
    const i = bars.length - 1;
    if (i < 5) return {};
    const j = i - 3, pivot = bars[j], bar = bars[i];
    const neighbors = [bars[j-2], bars[j-1], bars[j+1], bars[j+2]];
    if (neighbors.every(b => b.h < pivot.h)) highs.push({i:j, price:pivot.h});
    if (neighbors.every(b => b.l > pivot.l)) lows.push({i:j, price:pivot.l});
    const high = highs.at(-1), low = lows.at(-1);
    if (highs.length >= 2 && lows.length >= 2 && Math.max(high.i,low.i) > resetAt) {
      const hh = Math.sign(high.price-highs.at(-2).price), hl = Math.sign(low.price-lows.at(-2).price);
      if (hh && hh === hl && (!bias || bias === hh)) {
        bias = hh;
        protective = bias === 1 ? low : high;
      }
    }
    while (sweeps.length && sweeps[0].i < i-8) sweeps.shift();
    const breakSide = -bias;
    let broken, confirmation;
    if (protective && closeThrough(bar.c,protective.price,breakSide) &&
        !closeThrough(bars[i-1].c,protective.price,breakSide)) {
      broken = {i,side:breakSide,level:protective.price,pivotIndex:protective.i};
      bias = 0;
      protective = null;
      resetAt = i;
    }
    if (arm && ((broken && broken.side !== arm.side) || i-arm.i > 16 ||
        closeThrough(bar.c,arm.invalidation,-arm.side))) {
      arm = null;
    }
    if (arm && !arm.pullback) {
      const pullback = arm.side === 1 ? low : high;
      if (pullback?.i > arm.i) {
        const wick = arm.side === 1 ? 'h' : 'l';
        const level = Math[arm.side === 1 ? 'max' : 'min'](...bars.slice(arm.i,pullback.i+1).map(b => b[wick]));
        if (closeThrough(level,arm.level,arm.side)) {
          arm.pullback = {...pullback,level};
        }
      }
    }
    if (arm?.pullback && closeThrough(bar.c,arm.pullback.level,arm.side) &&
        !closeThrough(bars[i-1].c,arm.pullback.level,arm.side)) {
      const candidate = {i,side:arm.side,level:arm.pullback.level,
        pivotIndex:arm.pullback.i,chochIndex:arm.i,chochLevel:arm.level};
      if (details(bars,candidate,sweeps).displaced) {
        confirmation = candidate;
        arm = null;
      }
    }
    if (broken && (!arm || arm.side !== broken.side)) {
      arm = {...broken,invalidation:broken.side === 1 ? bar.l : bar.h};
    }
    const events = {break:broken && details(bars,broken,sweeps),
      confirmation:confirmation && details(bars,confirmation,sweeps)};
    if (low && bar.l < low.price && bar.c > low.price) sweeps.push({i,side:1,wick:bar.l});
    if (high && bar.h > high.price && bar.c < high.price) sweeps.push({i,side:-1,wick:bar.h});
    return events;
  }
  return update;
}

function details(bars,event,sweeps) {
  const {i,side} = event, b = bars[i], atr = priorAtr(bars,i);
  const strength = atr === null ? null : (b.c-b.o)*side/atr;
  const outer = side === 1 ? b.h-b.c : b.c-b.l;
  return {...event,atr,strength,displaced:strength >= 1 && outer <= .25*(b.h-b.l),
    sweep:sweeps.findLast(s => s.side === side) ?? null};
}

function origin(bars,event) {
  const {i,side} = event;
  let j = i-1;
  while (j >= 0 && direction(bars[j]) !== -side) j--;
  if (j < 0) return {reason:'origin_missing'};
  const bar = bars[j], zone = {low:bar.l,high:bar.h,at:bar.t*1000};
  if (!(zone.high > zone.low)) return {reason:'origin_zero_width'};
  const proximal = side === 1 ? zone.high : zone.low;
  const distal = side === 1 ? zone.low : zone.high;
  let departed = false;
  for (let k = j+1; k <= i; k++) {
    const candle = bars[k];
    if (closeThrough(candle.c,distal,-side)) return {reason:'origin_invalidated'};
    if (departed && candle.l <= zone.high && candle.h >= zone.low) return {reason:'origin_already_retested'};
    departed ||= closeThrough(candle.c,proximal,side);
  }
  if (!closeThrough(bars[i].c,proximal,side)) return {reason:'origin_not_departed'};
  return {zone,proximal,distal};
}

function candidate(bars, event, h1) {
  if (h1 !== event.side || !event.displaced) return null;
  const { zone, proximal, distal } = origin(bars, event);
  if (!zone) return null;
  const { side, i, chochIndex, level, pivotIndex } = event;
  const sl = distal - side * .10;
  const risk = (proximal - sl) * side, tp1 = proximal + side * 1.2 * risk;
  if (!(risk > 0 && sl > 0 && tp1 > 0)) return null;
  const at = bars[i].t * 1000 + BAR;
  return {
    at, side, entry: proximal, sl, tp1, zone, atr: event.atr,
    displacement: event.strength, sweep: event.sweep !== null,
    triggerId: 'confirmation:' + at + ':' + side,
    chochAt: bars[chochIndex].t * 1000 + BAR,
    chochLevel: event.chochLevel, mssAt: at, mssLevel: level, pivotAt: bars[pivotIndex].t * 1000
  };
}

function decision(bars, h1, scanAt, continuity) {
  if (!continuity || !Number.isSafeInteger(scanAt) ||
      !Number.isSafeInteger(continuity.segmentStart) ||
      continuity.segmentStart % BAR ||
      !Number.isSafeInteger(continuity.verifiedThrough) ||
      continuity.verifiedThrough < scanAt) return null;

  const latestClose = Math.floor(scanAt / BAR) * BAR;
  const closed = bars.filter(b => b.t * 1000 >= continuity.segmentStart &&
    b.t * 1000 + BAR <= latestClose);
  if (!closed.length || closed[0].t * 1000 !== continuity.segmentStart ||
      closed.at(-1).t * 1000 + BAR !== latestClose ||
      closed.some((b, i) => ![b.t, b.o, b.h, b.l, b.c].every(Number.isFinite) ||
        b.l <= 0 || b.h < Math.max(b.o, b.c) || b.l > Math.min(b.o, b.c) ||
        (i && (b.t - closed[i - 1].t) * 1000 !== BAR))) return null;

  // Rebuild from the verified segment boundary. A restart cannot inherit an arm
  // from a discontinuous or truncated feed snapshot.
  const update = structureStream(), prefix = [];
  let event;
  for (const candle of closed) {
    prefix.push(candle);
    event = update(prefix).confirmation;
  }
  return event ? candidate(closed, event, h1) : null;
}

module.exports = { BAR, decision };
