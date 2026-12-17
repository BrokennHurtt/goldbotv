'use strict';

function detect(candles, atr) {
  const c = candles || [];
  if (c.length < 20 || !Number.isFinite(atr) || atr <= 0)
    return { available: false };

  const ts = x => x.t > 1e12 ? x.t : x.t * 1000;

  if (c.some((x,i) => !x ||
    ![x.o,x.h,x.l,x.c,ts(x)].every(Number.isFinite) ||
    ts(x) <= 0 || x.l <= 0 ||
    x.h < Math.max(x.o,x.c) ||
    x.l > Math.min(x.o,x.c) ||
    (i > 0 && ts(x) <= ts(c[i-1]))))
    return { available:false, reason:'Invalid candle sequence' };

  const event = (i,data) => ({
    i,
    at:new Date(ts(c[i])).toISOString(),
    ageBars:c.length-1-i,
    ...data
  });

  function structure(strength) {
    const highs=[], lows=[], events=[];
    let direction=null, protectedHigh=null, protectedLow=null;
    const used=new Set();

    for (let i=strength*2;i<c.length;i++) {
      const j=i-strength, q=c[j], p=c[i];
      const neighbors=c.slice(j-strength,j+strength+1)
        .filter((_,k)=>k!==strength);

      if (neighbors.every(x=>q.h>x.h))
        highs.push({i:j,price:q.h});

      if (neighbors.every(x=>q.l<x.l))
        lows.push({i:j,price:q.l});

      const h=direction==='bear' && protectedHigh
        ? protectedHigh : highs[highs.length-1];

      const l=direction==='bull' && protectedLow
        ? protectedLow : lows[lows.length-1];

      const prev=c[i-1].c;

      const up=h && prev<=h.price &&
        p.c>h.price && !used.has('h'+h.i);

      const dn=l && prev>=l.price &&
        p.c<l.price && !used.has('l'+l.i);

      if (up && dn) continue;
      if (!up && !dn) continue;

      const side=up?'bull':'bear';
      const pivot=up?h:l;
      const reversal=direction!==null && direction!==side;
      const type=reversal?'CHoCH':direction?'BOS':'BREAK';

      const displacement=side==='bull'
        ? p.c-p.o>=atr : p.o-p.c>=atr;

      events.push(event(i,{
        type,side,level:pivot.price,
        mssCandidate:reversal && displacement
      }));

      used.add((up?'h':'l')+pivot.i);
      direction=side;

      if (up) {
        protectedLow=lows[lows.length-1] || null;
        protectedHigh=null;
      } else {
        protectedHigh=highs[highs.length-1] || null;
        protectedLow=null;
      }
    }

    return {
      direction,protectedHigh,protectedLow,
      latestBreak:events[events.length-1] || null,
      events:events.slice(-6),
      highs:highs.slice(-6),
      lows:lows.slice(-6)
    };
  }

  const internal=structure(2);
  const external=structure(5);
  const gaps=[], inversions=[], displacement=[];

  for (let i=2;i<c.length;i++) {
    const a=c[i-2],p=c[i];

    if (Math.abs(p.c-p.o)>=atr)
      displacement.push(event(i,{
        side:p.c>p.o?'bull':'bear'
      }));

    let g=null;
    if (a.h<p.l)
      g={side:'bull',low:a.h,high:p.l};
    else if (a.l>p.h)
      g={side:'bear',low:p.h,high:a.l};

    if (!g) continue;

    const later=c.slice(i+1);
    const broken=later.findIndex(x=>
      g.side==='bull'?x.c<g.low:x.c>g.high);

    const touched=later.some(x=>
      x.l<=g.high && x.h>=g.low);

    gaps.push(event(i,{
      ...g,status:broken>=0?'invalidated':
        touched?'touched':'untouched'
    }));

    if (broken>=0) {
      const k=i+1+broken;
      const side=g.side==='bull'?'bear':'bull';
      const valid=!c.slice(k+1).some(x=>
        side==='bull'?x.c<g.low:x.c>g.high);

      if (valid)
        inversions.push(event(k,{
          side,low:g.low,high:g.high
        }));
    }
  }

  function liquidity(s,strength) {
    const sweeps=[];
    for (let i=1;i<c.length;i++) {
      const p=c[i];
      const h=s.highs.filter(x=>x.i+strength<i).pop();
      const l=s.lows.filter(x=>x.i+strength<i).pop();

      if (h && p.h>h.price && p.c<h.price)
        sweeps.push(event(i,{side:'bear',level:h.price}));

      if (l && p.l<l.price && p.c>l.price)
        sweeps.push(event(i,{side:'bull',level:l.price}));
    }

    const equal=arr=>arr.flatMap((x,i)=>
      i>0 && Math.abs(x.price-arr[i-1].price)<=atr*0.1
        ? [x.price]:[]);

    return {
      sweeps:sweeps.slice(-6),
      equalHighs:equal(s.highs),
      equalLows:equal(s.lows)
    };
  }

  let range=null,oteCandidates=null;
  let oteStatus='no_structure_break';
  let oteAnchors=null;

  const br=external.latestBreak;

  if (br) {
    const bull=br.side==='bull';

    const origins=bull?external.lows:external.highs;
    const targets=bull?external.highs:external.lows;

    const origin=origins.filter(x=>x.i+5<=br.i).pop();

    const target=targets.filter(x=>
      x.i>=br.i &&
      x.i+5<c.length &&
      (bull?x.price>br.level:x.price<br.level)
    ).pop();

    oteStatus='awaiting_confirmed_impulse';

    if (origin && target && origin.i<target.i) {
      const high=bull?target.price:origin.price;
      const low=bull?origin.price:target.price;

      const invalidated=c.slice(target.i+1).some(x=>
        x.h>high || x.l<low
      );

      if (high>low && !invalidated) {
        const width=high-low;
        const mid=(high+low)/2;
        const price=c[c.length-1].c;

        range={
          high,low,mid,
          location:price>mid?'premium':
            price<mid?'discount':'equilibrium'
        };

        oteCandidates=bull
          ? {bull:[high-width*0.79,high-width*0.62]}
          : {bear:[low+width*0.62,low+width*0.79]};

        oteAnchors={
          side:br.side,
          origin:event(origin.i,{price:origin.price}),
          target:event(target.i,{price:target.price}),
          structureBreak:br
        };

        oteStatus='valid_candidate';
      } else {
        oteStatus='invalidated_range';
      }
    }
  }

  return {
    available:true,
    direction:external.direction,
    internalStructure:internal,
    externalStructure:external,
    internalLiquidity:liquidity(internal,2),
    externalLiquidity:liquidity(external,5),
    displacement:displacement.slice(-5),
    fvg:gaps.filter(x=>x.status!=='invalidated').slice(-5),
    ifvgCandidates:inversions.sort((a,b)=>a.i-b.i).slice(-3),
    range,oteCandidates,oteStatus,oteAnchors
  };
}

module.exports = { detect };
