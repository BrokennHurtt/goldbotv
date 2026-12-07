function fvgs(c, keep) {
  if (!c || !Array.isArray(c)) return [];
  const out = [];
  for (let i = 2; i < c.length; i++) {
    const a = c[i - 2], b = c[i];
    if (a.h < b.l) out.push({ type: 'bull', low: a.h, high: b.l, i: i });
    else if (a.l > b.h) out.push({ type: 'bear', low: b.h, high: a.l, i: i });
  }
  return out.slice(-keep);
}
function bprs(f) {
  if (!f || !Array.isArray(f)) return [];
  const out = [];
  const bulls = f.filter(function (z) { return z.type === 'bull'; });
  const bears = f.filter(function (z) { return z.type === 'bear'; });
  bulls.forEach(function (b) {
    bears.forEach(function (s) {
      const lo = Math.max(b.low, s.low);
      const hi = Math.min(b.high, s.high);
      if (lo < hi && Math.abs((b.i || 0) - (s.i || 0)) <= 10) out.push({ type: 'bpr', low: lo, high: hi });
    });
  });
  return out;
}
function findOB(candles, side, price) {
  try {
    const c = (candles || []).filter(function (x) {
      return x && isFinite(Number(x.o)) && isFinite(Number(x.c));
    });
    if (c.length < 25) return null;
    let sum = 0;
    for (let k = c.length - 14; k < c.length; k++) {
      const pc = Number(c[k - 1].c), hh = Number(c[k].h), ll = Number(c[k].l);
      sum += Math.max(hh - ll, Math.abs(hh - pc), Math.abs(ll - pc));
    }
    const atr = sum / 14;
    if (!atr) return null;
    for (let i = c.length - 1; i >= 20; i--) {
      const o = Number(c[i].o), cl = Number(c[i].c);
      if (Math.abs(cl - o) < 1.2 * atr) continue;
      const up = cl > o;
      if (side === 'BUY' && !up) continue;
      if (side === 'SELL' && up) continue;
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        const jo = Number(c[j].o), jc = Number(c[j].c);
        const opp = side === 'BUY' ? (jc < jo) : (jc > jo);
        if (!opp) continue;
        const _lo = Math.min(jo, jc), _hi = Math.max(jo, jc);
        if (price != null) {
          if (side === 'BUY' && _hi >= price) continue;
          if (side === 'SELL' && _lo <= price) continue;
        }
        return { low: _lo, high: _hi };
      }
    }
    return null;
  } catch (e) { return null; }
}
module.exports = { fvgs: fvgs, bprs: bprs, findOB: findOB };