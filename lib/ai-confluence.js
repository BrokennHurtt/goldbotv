'use strict';

function detect(candles, atr) {
  const c = (candles || []).filter(x =>
    x && [x.o,x.h,x.l,x.c].every(Number.isFinite)
    && x.h >= Math.max(x.o,x.c)
    && x.l <= Math.min(x.o,x.c)
  );

  if (c.length < 20 || !Number.isFinite(atr) || atr <= 0)
    return { available: false };

  const highs = [], lows = [], gaps = [];
  const events = [];
  const tolerance = atr * 0.1;
  let direction = null;
  let brokenHigh = -1, brokenLow = -1;

  for (let i = 2; i < c.length; i++) {
    const p = c[i], a = c[i-2];

    if (i >= 4) {
      const j = i-2;
      const q = c[j];
      const neighbors = [c[j-2],c[j-1],c[j+1],c[j+2]];

      if (neighbors.every(x => q.h > x.h))
        highs.push({i:j, price:q.h});

      if (neighbors.every(x => q.l < x.l))
        lows.push({i:j, price:q.l});
    }

    const h = highs[highs.length-1];
    const l = lows[lows.length-1];
    const displacement = Math.abs(p.c-p.o) >= atr;

    if (h && p.c > h.price && brokenHigh !== h.i) {
      events.push({
        i, side:'bull',
        type:direction === 'bear' ? 'CHoCH' :
          direction === 'bull' ? 'BOS' : 'BREAK',
        level:h.price,
        mssCandidate:direction === 'bear' && displacement
      });
      direction = 'bull';
      brokenHigh = h.i;
    }

    if (l && p.c < l.price && brokenLow !== l.i) {
      events.push({
        i, side:'bear',
        type:direction === 'bull' ? 'CHoCH' :
          direction === 'bear' ? 'BOS' : 'BREAK',
        level:l.price,
        mssCandidate:direction === 'bull' && displacement
      });
      direction = 'bear';
      brokenLow = l.i;
    }

    if (h && p.h > h.price && p.c < h.price)
      events.push({i,type:'SWEEP',side:'bear',level:h.price});

    if (l && p.l < l.price && p.c > l.price)
      events.push({i,type:'SWEEP',side:'bull',level:l.price});

    if (displacement)
      events.push({i,type:'DISPLACEMENT',
        side:p.c > p.o ? 'bull' : 'bear'});

    if (a.h < p.l)
      gaps.push({i,side:'bull',low:a.h,high:p.l});

    if (a.l > p.h)
      gaps.push({i,side:'bear',low:p.h,high:a.l});
  }

  const equalLevels = (arr) => arr.slice(-6)
    .flatMap((x,i,a) => i > 0 &&
      Math.abs(x.price-a[i-1].price) <= tolerance
      ? [x.price] : []);

  const inversions = gaps.flatMap(g => {
    const index = c.findIndex((x,i) => i > g.i &&
      (g.side === 'bull' ? x.c < g.low : x.c > g.high));

    return index < 0 ? [] : [{
      i:index,
      side:g.side === 'bull' ? 'bear' : 'bull',
      low:g.low, high:g.high
    }];
  });

  const range = c.slice(-40);
  const high = Math.max(...range.map(x=>x.h));
  const low = Math.min(...range.map(x=>x.l));
  const width = high-low;
  const mid = (high+low)/2;
  const price = c[c.length-1].c;

  return {
    available:true,
    direction,
    events:events.filter(x=>x.i>=c.length-20).slice(-10),
    equalHighs:equalLevels(highs),
    equalLows:equalLevels(lows),
    fvg:gaps.slice(-5),
    ifvgCandidates:inversions.slice(-3),
    range:{
      high,low,mid,
      location:price>mid?'premium':
        price<mid?'discount':'equilibrium'
    },
    oteCandidates:{
      bull:[high-width*0.79,high-width*0.62],
      bear:[low+width*0.62,low+width*0.79]
    },
    internalHighs:highs.slice(-3),
    internalLows:lows.slice(-3)
  };
}

module.exports = { detect };
