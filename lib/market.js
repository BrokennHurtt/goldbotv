'use strict';
const { eligibleDuration, isScheduledClosed } = require('./exness-xauusd-sessions');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const BIN_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const BINT = { M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '1h', H4: '4h', D1: '1d' };

const YMAP = {
  XAGUSD: ['XAGUSD=X', 'SI=F'],
  EURUSD: ['EURUSD=X'],
  GBPUSD: ['GBPUSD=X'],
  USDJPY: ['USDJPY=X'],
  AUDUSD: ['AUDUSD=X'],
  USDCAD: ['USDCAD=X'],
  BTCUSD: ['BTC-USD'],
  ETHUSD: ['ETH-USD']
};
const YINT = { M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '60m', H4: '60m', D1: '1d' };

const CACHE = new Map();
const TTL = 60000;
let spotCache = { at: 0, price: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function malformedWebsiteCandles() {
  return Object.assign(new Error('Malformed provider candle data'), { code: 'MARKET_DATA_STALE' });
}

function websiteCandles(rows, extract, { strings = false, descending = false } = {}) {
  if (!Array.isArray(rows)) throw malformedWebsiteCandles();
  let previous = descending ? Infinity : 0;
  const bars = rows.map((row, i) => {
    const [t, open, high, low, close, volume] = extract(row, i);
    const [o, h, l, c] = [open, high, low, close].map(value =>
      strings && typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value);
    if (!Number.isSafeInteger(t) || t <= 0 || (descending ? t >= previous : t <= previous) ||
        ![o, h, l, c].every(value => Number.isFinite(value) && value > 0) ||
        h < Math.max(o, l, c) || l > Math.min(o, h, c))
      throw malformedWebsiteCandles();
    previous = t;
    return { t, o, h, l, c, v: Number(volume) || 0 };
  });
  return descending ? bars.reverse() : bars;
}

function websiteSecondsFromMillis(value) {
  if (!Number.isSafeInteger(value) || value % 1000 !== 0) throw malformedWebsiteCandles();
  return value / 1000;
}

async function binanceKlines(sym, interval, limit, strict) {
  let lastErr;
  for (const host of BIN_HOSTS) {
    try {
      const u = host + '/api/v3/klines?symbol=' + sym + '&interval=' + interval + '&limit=' + Math.min(limit, 5000);
      const r = await fetch(u, { headers: { 'user-agent': UA }, ...(strict ? {} : { signal: AbortSignal.timeout(10000) }) });
      if (!r.ok) throw new Error('binance ' + r.status);
      const j = await r.json();
      if (!Array.isArray(j) || !j.length) throw new Error('empty klines');
      if (strict) return websiteCandles(j, k => [
        websiteSecondsFromMillis(k?.[0]), ...k.slice(1, 6)
      ], { strings: true });
      return j.map((k) => ({ t: k[0] / 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    } catch (e) {
      if (e.code === 'MARKET_DATA_STALE') throw e;
      lastErr = e;
      await sleep(250);
    }
  }
  throw lastErr || new Error('binance failed');
}

async function spotGold(strict) {
  if (Date.now() - spotCache.at < 2000 && spotCache.price) return spotCache.price;
  try {
    const r = await fetch('https://api.gold-api.com/price/XAU', { headers: { 'user-agent': UA },
      ...(strict ? {} : { signal: AbortSignal.timeout(10000) }) });
    if (!r.ok) return spotCache.price || 0;
    const j = await r.json();
    const p = Number(j.price);
    if (!isFinite(p) || p <= 0) return spotCache.price || 0;
    spotCache = { at: Date.now(), price: p };
    return p;
  } catch (e) {
    return spotCache.price || 0;
  }
}

async function yahoo(sym, interval, strict, rangeHint) {
  const range = rangeHint || (interval === '1d' ? '2y' : '5d');
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  let lastErr;

  for (let a = 0; a < 3; a++) {
    const u = hosts[a % 2] + '/v8/finance/chart/' + String(sym).replace(/[^A-Za-z0-9=^.\-]/g, '') +
      '?interval=' + interval + '&range=' + (a === 2 ? '1d' : range);
    try {
      const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'application/json' },
        ...(strict ? {} : { signal: AbortSignal.timeout(10000) }) });
      if (!r.ok) throw new Error('yahoo ' + r.status);
      const j = await r.json();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) throw new Error('no data for ' + sym);
      const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
      const ts = res.timestamp || [];
      if (strict && ts.length) return websiteCandles(ts, (time, i) => [
        time, q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i], q.volume?.[i]
      ]);
      const out = [];
      for (let i = 0; i < ts.length; i++) {
        const values = [q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]];
        if (!Number.isFinite(ts[i]) || !values.every(v => Number.isFinite(v) && v > 0)) continue;
        const [o, h, l, c] = values;
        if (h < Math.max(o, l, c) || l > Math.min(o, h, c)) continue;
        out.push({ t: ts[i], o, h, l, c, v: q.volume?.[i] || 0 });
      }
      if (!out.length) throw new Error('empty series for ' + sym);
      return out;
    } catch (e) {
      if (e.code === 'MARKET_DATA_STALE') throw e;
      lastErr = e;
      await sleep(300);
    }
  }
  throw lastErr || new Error('yahoo failed');
}

function aggregate(c, n) {
  const out = [];
  for (let i = 0; i < c.length; i += n) {
    const g = c.slice(i, i + n);
    if (!g.length) break;
    out.push({
      t: g[0].t,
      o: g[0].o,
      h: Math.max.apply(null, g.map((x) => x.h)),
      l: Math.min.apply(null, g.map((x) => x.l)),
      c: g[g.length - 1].c,
      v: g.reduce((s, x) => s + x.v, 0)
    });
  }
  return out;
}

function shift(candles, offset) {
  if (!offset) return candles;
  return candles.map((c) => ({ t: c.t, o: c.o + offset, h: c.h + offset, l: c.l + offset, c: c.c + offset, v: c.v }));
}

const MT5_URL = process.env.MT5_URL || 'http://127.0.0.1:5001';
const MT5_TF = { M5: 'M5', M15: 'M15', H1: 'H1', H4: 'H4', '5m': 'M5', '15m': 'M15', '1h': 'H1', '4h': 'H4' };
const MT5_CACHE = new Map();
const MT5_INFLIGHT = new Map();

async function mt5Candles(tf, limit, strict, adaptive = false) {
  if (global.__FAST_MODE) throw new Error('fast mode');
  const cacheKey = adaptive ? tf + '|adaptive' : strict ? tf + '|website' : tf;
  const requested = Math.min(limit, 5000);
  const hit = MT5_CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < 1500 && hit.candles.length >= requested)
    return hit.candles.slice(-requested);
  const pending = MT5_INFLIGHT.get(cacheKey);
  if (pending && pending.limit >= requested) return (await pending.task).slice(-requested);
  const task = fetchMt5Candles(tf, requested, strict, adaptive);
  const request = { limit: requested, task };
  MT5_INFLIGHT.set(cacheKey, request);
  try {
    const candles = await task;
    if (MT5_INFLIGHT.get(cacheKey) === request)
      MT5_CACHE.set(cacheKey, { at: Date.now(), candles });
    return candles.slice(-requested);
  } finally {
    if (MT5_INFLIGHT.get(cacheKey) === request) MT5_INFLIGHT.delete(cacheKey);
  }
}

async function fetchMt5Candles(tf, limit, strict, adaptive) {
  const u = MT5_URL + '/candles?tf=' + encodeURIComponent(tf) + '&n=' + limit + (adaptive ? '&tracker=1' : '');
  const r = await fetch(u, { headers: { 'user-agent': UA },
    ...(strict && !adaptive ? {} : { signal: AbortSignal.timeout(10000) }) });
  if (!r.ok) throw new Error('mt5 ' + r.status);
  const j = await r.json();
  if (!Array.isArray(j.candles) || !j.candles.length) throw new Error('mt5 empty');
  if (adaptive && (j.source_symbol !== 'XAUUSD' || j.price_basis !== 'bid')) throw new Error('Unverified Adaptive candle source');
  const out = strict ? websiteCandles(j.candles,c=>[
    websiteSecondsFromMillis(c?.t), c.o, c.h, c.l, c.c, c.v
  ]) : j.candles.map((c) => ({ t: Math.round(c.t / 1000), o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v || 0 }));
  return out;
}
const TWELVE_CACHE = new Map();
const TWELVE_INFLIGHT = new Map();
const diagnostics = typeof process !== 'undefined' && process.env.GOLDBOT_DIAGNOSTICS === '1'
  ? require('./diagnostics') : null;

async function twelve(tf, limit, kind = 'strategy', strict, refresh = false) {
  if (global.__FAST_MODE && kind === 'strategy') {
    throw new Error('fast mode');
  }
  const key = kind + '|' + tf + '|' + limit + (strict ? '|website' : '');
  const cached = TWELVE_CACHE.get(key);
  if (!refresh && cached && Date.now() - cached.at < 60000) {
    return cached.bars.slice();
  }
  if (TWELVE_INFLIGHT.has(key)) {
    return (await TWELVE_INFLIGHT.get(key)).slice();
  }
  const task = (async () => {
    const bars = await twelveRaw(tf, limit, kind, strict);
    if (kind === 'tracker') {
      for (const [entry, record] of TWELVE_CACHE) {
        if (entry.startsWith('tracker|') && Date.now() - record.at >= 60000) TWELVE_CACHE.delete(entry);
      }
      const keys = [...TWELVE_CACHE.keys()].filter(entry => entry.startsWith('tracker|'));
      if (keys.length >= 8) TWELVE_CACHE.delete(keys[0]);
    }
    TWELVE_CACHE.set(key, { at: Date.now(), bars });
    return bars;
  })();
  TWELVE_INFLIGHT.set(key, task);
  try {
    return (await task).slice();
  } finally {
    TWELVE_INFLIGHT.delete(key);
  }
}

async function twelveRaw(tf, limit, kind = 'strategy', strict) {
  if (global.__FAST_MODE && kind === 'strategy') throw new Error('fast mode');
  const KEY = process.env.TWELVE_KEY;
  if (!KEY) throw new Error('no TWELVE_KEY');
  const M = { M1: '1min', M5: '5min', M15: '15min', M30: '30min', H1: '1h', H4: '4h', D1: '1day' };
  const u = 'https://api.twelvedata.com/time_series?symbol=XAU/USD' +
    '&interval=' + (M[tf] || '15min') + '&outputsize=' + Math.min(limit, 5000) +
    '&timezone=UTC&apikey=' + KEY;
  await require('./api-budget').reserveTwelveCredit(kind);
  if (!strict) diagnostics?.emit('credit_reserved', { provider: 'twelvedata', kind, tf, limit });
  const trackerSnapshotAt = kind === 'tracker' ? Date.now() : 0;
  const r = await fetch(u, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error('twelve ' + r.status);
  const j = await r.json();
  if (j.status === 'error') throw new Error('twelve: ' + (j.message || 'error'));
  const v = j.values || [];
  if (!v.length) throw new Error('twelve empty');
  if (strict) return websiteCandles(v,x=>{
    const stamp = x?.datetime;
    if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp))
      throw malformedWebsiteCandles();
    const iso = stamp.replace(' ', 'T') + '.000Z';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) throw malformedWebsiteCandles();
    return [ms / 1000,x.open,x.high,x.low,x.close,0];
  }, { strings: true, descending: true });
  if (kind === 'tracker') {
    if (!Array.isArray(v)) {
      throw new Error('Invalid tracker response');
    }

    const currentMinute = Math.floor(trackerSnapshotAt / 60000) * 60;
    const receivedMinute = Math.floor(Date.now() / 60000) * 60;
    const seen = new Set();
    return v.map(x => {
      const stamp = x?.datetime;
      if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp)) {
        throw new Error('Invalid tracker timestamp');
      }
      const iso = stamp.replace(' ', 'T') + '.000Z';
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) {
        throw new Error('Invalid tracker timestamp');
      }
      const t = ms / 1000;
      if (t > receivedMinute) throw new Error('Future tracker candle');
      if (seen.has(t)) throw new Error('Duplicate tracker candle');
      seen.add(t);

      const prices = [x.open, x.high, x.low, x.close];

      if (prices.some(n =>
        typeof n !== 'number' &&
        !(typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n))
      )) {
        throw new Error('Invalid tracker OHLC');
      }

      const [o, h, l, c] = prices.map(Number);

      if (![t, o, h, l, c].every(Number.isFinite) ||
          t <= 0 || t % 60 !== 0 ||
          Math.min(o, h, l, c) <= 0 ||
          h < Math.max(o, c, l) ||
          l > Math.min(o, c, h)) {
        throw new Error('Invalid tracker candle');
      }

      return { t, o, h, l, c, v: 0 };
    }).filter(bar => bar.t < currentMinute).sort((a, b) => a.t - b.t);
  }

  const out = v.map(function (x) {
    return { t: Math.floor(Date.parse(x.datetime.replace(' ', 'T') + 'Z') / 1000),
             o: +x.open, h: +x.high, l: +x.low, c: +x.close, v: 0 };
  }).filter(function (x) { return isFinite(x.t) && isFinite(x.o); });
  out.sort(function (a, b) { return a.t - b.t; }); while (out.length > 20 && out[out.length - 1].h === out[out.length - 1].l) out.pop();
  return out;
}

async function getCandles(symbol, tf = 'M15', limit = 300, strict = false) {
  function tagged(bars, provider, sourceSymbol) {
    if (!strict) Object.defineProperties(bars, {
      provider: { value: provider },
      sourceSymbol: { value: sourceSymbol ?? null }
    });
    return bars;
  }
  function failed(provider, error) {
    if (!strict && diagnostics) diagnostics.emit('strategy_provider_unavailable', { provider, tf, reason: diagnostics.errorKind(error) });
  }
  const mt5Symbol = MT5_URL === 'http://127.0.0.1:5001' ? 'XAUUSD' : null;
  try { const bars = await mt5Candles(MT5_TF[tf], limit, strict); if (bars?.length) return tagged(bars, 'mt5', mt5Symbol); }
  catch (error) { if (error.code === 'MARKET_DATA_STALE') throw error; failed('mt5', error); }
  try { const bars = await twelve(tf, limit, 'strategy', strict); if (bars?.length) return tagged(bars, 'twelvedata', 'XAU/USD'); }
  catch (error) { if (error.code === 'MARKET_DATA_STALE') throw error; failed('twelvedata', error); }
  const key = symbol + '|' + tf + (strict ? '|website' : '');
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return tagged(hit.candles.slice(-limit), hit.provider, hit.sourceSymbol);

  const interval = BINT[tf] || '15m';
  let out = null;
  let provider;
  let sourceSymbol;

  if (/USDT$/.test(symbol)) {
    out = await binanceKlines(symbol, interval, limit, strict);
    provider = 'binance';
    sourceSymbol = symbol;
  } else if (symbol === 'XAUUSD') {
    if (MT5_TF[tf]) {
      try { out = await mt5Candles(MT5_TF[tf], limit, strict); provider = 'mt5'; sourceSymbol = mt5Symbol; } catch (e) { if (e.code === 'MARKET_DATA_STALE') throw e; failed('mt5', e); }
    }
    if (!out) try {
      const raw = await binanceKlines('PAXGUSDT', interval, limit, strict);
      const spot = await spotGold(strict);
      const last = raw[raw.length - 1].c;
      const offset = spot > 0 && last > 0 ? spot - last : 0;
      out = shift(raw, offset);
      provider = 'paxg_shifted';
      sourceSymbol = 'PAXGUSDT';
    } catch (e) { if (e.code === 'MARKET_DATA_STALE') throw e;
      failed('paxg_shifted', e);
    }
    if (!out) {
      const cands = ['XAUUSD=X', 'GC=F'];
      let err;
      for (const c of cands) {
        try {
          const hourlyFallback = !strict && tf === 'H4';
          const requestedAt = Date.now();
          out = await yahoo(c, YINT[tf] || '15m', strict, hourlyFallback ? '1mo' : undefined);
          if (hourlyFallback) {
            const hourly = new Map(out.map(bar => [bar.t, bar]));
            const hours = [...hourly.values()].sort((a, b) => a.t - b.t)
              .filter(bar => bar.t % 14400 === 0 && bar.t + 14400 <= requestedAt / 1000)
              .flatMap(bar => {
                const group = [bar, hourly.get(bar.t + 3600), hourly.get(bar.t + 7200), hourly.get(bar.t + 10800)];
                return group.every(Boolean) ? group : [];
              });
            out = aggregate(hours, 4);
            if (!out.length) throw new Error('No complete Yahoo H4 bars');
          }
          provider = c === 'GC=F' ? 'yahoo_gold_futures' : 'yahoo_xau';
          sourceSymbol = c;
          break;
        } catch (e2) {
          if (e2.code === 'MARKET_DATA_STALE') throw e2;
          out = null;
          err = e2;
        }
      }
      if (!out) throw err || new Error('no gold data');
    }
  } else {
    const cands = YMAP[symbol];
    if (!cands) throw new Error('unsupported symbol: ' + symbol);
    let err;
    for (const c of cands) {
      try { out = await yahoo(c, YINT[tf] || '15m', strict); provider = 'yahoo'; sourceSymbol = c; break; } catch (e) { if (e.code === 'MARKET_DATA_STALE') throw e; err = e; }
    }
    if (!out) throw err || new Error('no data for ' + symbol);
  }

  if (tf === 'H4' && symbol !== 'XAUUSD') out = aggregate(out, 4);
  out = out.slice(-Math.max(limit, 320));
  CACHE.set(key, { at: Date.now(), candles: out, provider, sourceSymbol });
  return tagged(out.slice(-limit), provider, sourceSymbol);
}

async function fastPrice() {
  try {
    const r = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=XAUTUSDT', { headers: { 'user-agent': UA } });
    if (r.ok) {
      const j = await r.json();
      const p = Number(j.price);
      if (p > 0) return p;
    }
  } catch (e) { }
  try {
    const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d', { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (r.ok) {
      const j = await r.json();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (res && res.meta && Number(res.meta.regularMarketPrice) > 0) return Number(res.meta.regularMarketPrice);
      if (res && res.indicators && res.indicators.quote && res.indicators.quote[0]) {
        const c = res.indicators.quote[0].close;
        if (c && c.length) {
          for (let i = c.length - 1; i >= 0; i--) {
            const v = Number(c[i]);
            if (v > 0) return v;
          }
        }
      }
    }
  } catch (e) { }
  return 0;
}
async function biquotePrice() {
  const r = await fetch('https://biquote.io/api/XAUUSD?allowStale=false', {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(5000)
  });
  if (!r.ok) throw Error('Biquote HTTP ' + r.status);
  const q = await r.json();
  const bid = Number(q.bid);
  const ask = Number(q.ask);
  const at = Date.parse(q.timestamp);
  const age = Date.now() - at;
  if (q.symbol !== 'XAUUSD' ||
      !Number.isFinite(bid) || !Number.isFinite(ask) ||
      bid <= 0 || ask < bid ||
      !Number.isFinite(age) || age > 15000 || age < -5000) {
    throw Error('Invalid or stale Biquote quote');
  }
  return { bid, ask, mid: (bid + ask) / 2, at };
}

async function trackerCandles(limit = 1800, refresh = false) {
  const bars = await twelve('M1', limit, 'tracker', false, refresh);
  return validateTrackerBars(bars);
}

function validateTrackerBars(bars) {
  const now = Math.floor(Date.now() / 1000);
  const currentMinute = Math.floor(now / 60) * 60;
  const seen = new Set();

  for (const bar of bars) {
    const { t, o, h, l, c } = bar;
    if (![t, o, h, l, c].every(Number.isFinite) || t <= 0 || t % 60 !== 0 ||
        Math.min(o, h, l, c) <= 0 || h < Math.max(o, l, c) || l > Math.min(o, h, c)) {
      throw new Error('Invalid tracker OHLC or timestamp');
    }
    if (bar.t > currentMinute) {
      throw new Error('Future tracker candle');
    }
    if (seen.has(bar.t)) {
      throw new Error('Duplicate tracker candle');
    }
    seen.add(bar.t);
  }

  const closed = bars.filter(bar => bar.t + 60 <= now &&
    !isScheduledClosed(bar.t * 1000, (bar.t + 60) * 1000)).sort((a, b) => a.t - b.t);

  if (!closed.length) {
    throw new Error('No closed tracker candles');
  }

  const latest = closed[closed.length - 1];

  if (eligibleDuration((latest.t + 60) * 1000, now * 1000, 'exit') > 120000) {
    throw new Error('Stale tracker candles');
  }

  return closed;
}

function validateTrackerCoverage(bars, fromMs, toMs, purpose = 'exit', deadline = toMs) {
  if (!Number.isFinite(fromMs) ||
      !Number.isFinite(toMs) ||
      fromMs <= 0 || toMs < fromMs) {
    throw new Error('Invalid coverage range');
  }

  const first = Math.floor(fromMs / 60000) * 60;
  const last = Math.floor(toMs / 60000) * 60 - 60;

  if (last < first) {
    return { ok: false, reason: 'No complete M1 interval' };
  }

  const times = new Set((bars || []).map(b => b.t));

  const missing = [];
  let missingCount = 0;
  let interval;
  for (let t = first; t <= last; t += 60) {
    if (times.has(t) || eligibleDuration(Math.max(t * 1000, fromMs),
      Math.min((t + 60) * 1000, deadline), purpose) === 0) {
      interval = undefined;
      continue;
    }
    missingCount++;
    if (interval) interval.to = (t + 60) * 1000;
    else if (missing.length < 8) {
      interval = { from: t * 1000, to: (t + 60) * 1000 };
      missing.push(interval);
    }
  }
  if (missingCount) return {
    ok: false, reason: 'Missing M1 candle', missingAt: missing[0].from, missingCount, missing
  };

  return { ok: true };
}

const trackerSnapshots = new Map();
const trackerRequests = new Map();
const TRACKER_BRIDGE_CAP = 1000;

async function trackerSnapshot(provider, from, until) {
  if (provider !== 'mt5' && provider !== 'twelvedata') throw new Error('Unknown tracker provider');
  if (!Number.isFinite(from) || !Number.isFinite(until) || from <= 0 || until < from) {
    throw new Error('Invalid tracker snapshot window');
  }
  const cached = trackerSnapshots.get(provider);
  if (cached && Date.now() - cached.at < 15000 && validateTrackerCoverage(cached.bars, from, until).ok) {
    return cached;
  }

  const required = Math.max(5, Math.ceil((Date.now() - from) / 60000) + 5);
  const limit = Math.min(required, provider === 'mt5' ? TRACKER_BRIDGE_CAP : 5000);
  const inflight = trackerRequests.get(provider);
  if (inflight) {
    const snapshot = await inflight.task;
    if (inflight.limit >= limit || validateTrackerCoverage(snapshot.bars, from, until).ok) return snapshot;
    return trackerSnapshot(provider, from, until);
  }

  const task = (async () => {
    let bars;
    if (provider === 'mt5') {
      const response = await fetch(MT5_URL + '/candles?tf=M1&n=' + limit + '&tracker=1', {
        headers: { 'user-agent': UA }, signal: AbortSignal.timeout(9000)
      });
      if (!response.ok) throw new Error('tracker mt5 ' + response.status);
      const payload = await response.json();
      if (payload.error || !Array.isArray(payload.candles) || !payload.candles.length) {
        throw new Error('tracker mt5 empty');
      }
      if (payload.source_symbol !== 'XAUUSD' || payload.price_basis !== 'bid') {
        throw new Error('Unexpected tracker MT5 feed identity');
      }
      bars = validateTrackerBars(payload.candles.map(c => ({
        t: c.t / 1000, o: c.o, h: c.h, l: c.l, c: c.c
      })));
    } else {
      bars = await trackerCandles(limit, true);
    }
    const snapshot = { provider, sourceSymbol: provider === 'mt5' ? 'XAUUSD' : 'XAU/USD',
      priceBasis: provider === 'mt5' ? 'bid' : 'provider_ohlc', bars, at: Date.now() };
    if (validateTrackerCoverage(bars, from, until).ok) trackerSnapshots.set(provider, snapshot);
    return snapshot;
  })();
  trackerRequests.set(provider, { task, limit });
  try {
    return await task;
  } finally {
    if (trackerRequests.get(provider)?.task === task) trackerRequests.delete(provider);
  }
}

module.exports = {
  getCandles, spotGold, fastPrice,
  getAdaptiveCandles: (tf, limit = 120) => {
    if (!['H4', 'H1', 'M15', 'M5'].includes(tf)) throw new Error('Unsupported timeframe');
    return mt5Candles(tf, limit, true, true);
  },
  biquotePrice, trackerCandles, trackerSnapshot, validateTrackerCoverage
};





