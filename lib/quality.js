'use strict';

function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0; }

function assess(candles) {
  const c = (candles || []).slice(-60);
  if (c.length < 25) return { score: 50, level: 'mixed', reasons: ['not enough candles'] };

  const reasons = [];
  let score = 0;

  const closes = c.map((x) => x.c);
  let net = Math.abs(closes[closes.length - 1] - closes[0]);
  let path = 0;
  for (let i = 1; i < closes.length; i++) path += Math.abs(closes[i] - closes[i - 1]);
  const er = path > 0 ? net / path : 0;
  score += Math.min(er, 1) * 60;


  const trs = [];
  for (let i = 1; i < c.length; i++) {
    trs.push(Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c)));
  }
  const recentAtr = mean(trs.slice(-14));
  const baseAtr = mean(trs) || recentAtr || 1;
  const ratio = baseAtr > 0 ? recentAtr / baseAtr : 1;
  score += (1 - Math.min(Math.abs(ratio - 1), 1)) * 20;

  let wick = 0;
  const tail = c.slice(-20);
  for (const k of tail) {
    const rng = k.h - k.l;
    if (rng > 0) wick += (rng - Math.abs(k.c - k.o)) / rng;
  }
  wick = wick / Math.max(1, tail.length);
  score += (1 - Math.min(wick, 1)) * 20;

  score = Math.round(Math.max(0, Math.min(100, score)));
  const level = score >= 60 ? 'clean' : score >= 35 ? 'mixed' : 'choppy';
  if (level === 'clean') {
    reasons.push('orderly candles and steady range');
  } else {
    if (er < 0.15) reasons.push('price chopping sideways with no net progress');
    else if (er < 0.3) reasons.push('weak directional progress');
    if (ratio > 1.8) reasons.push('volatility spiking well above normal');
    else if (ratio > 1.3) reasons.push('volatility elevated above normal');
    if (wick > 0.55) reasons.push('long wicks on both sides');
    else if (wick > 0.4) reasons.push('candles leaving long wicks');
    if (!reasons.length) reasons.push('no clear edge in current structure');
  }
  return { score, level, reasons };
}

module.exports = { assess };

