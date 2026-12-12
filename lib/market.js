'use strict';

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

async function binanceKlines(sym, interval, limit) {
  let lastErr;
  for (const host of BIN_HOSTS) {
    try {
      const u = host + '/api/v3/klines?symbol=' + sym + '&interval=' + interval + '&limit=' + Math.min(limit, 5000);
      const r = await fetch(u, { headers: { 'user-agent': UA } });
      if (!r.ok) throw new Error('binance ' + r.status);
      const j = await r.json();
      if (!Array.isArray(j) || !j.length) throw new Error('empty klines');
      return j.map((k) => ({ t: k[0] / 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    } catch (e) {
      lastErr = e;
      await sleep(250);
    }
  }
  throw lastErr || new Error('binance failed');
}

async function spotGold() {
  if (Date.now() - spotCache.at < 2000 && spotCache.price) return spotCache.price;
  try {
    const r = await fetch('https://api.gold-api.com/price/XAU', { headers: { 'user-agent': UA } });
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

async function yahoo(sym, interval) {
  const range = interval === '1d' ? '2y' : '5d';
  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  let lastErr;

  for (let a = 0; a < 3; a++) {
    const u = hosts[a % 2] + '/v8/finance/chart/' + String(sym).replace(/[^A-Za-z0-9=^.\-]/g, '') +
      '?interval=' + interval + '&range=' + (a === 2 ? '1d' : range);
    try {
      const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'application/json' } });
      if (!r.ok) throw new Error('yahoo ' + r.status);
      const j = await r.json();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) throw new Error('no data for ' + sym);
      const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
      const ts = res.timestamp || [];
      const out = [];
      for (let i = 0; i < ts.length; i++) {
        if (!q.o || q.o[i] == null || q.c[i] == null) continue;
        out.push({ t: ts[i], o: q.o[i], h: q.h[i], l: q.l[i], c: q.c[i], v: (q.v && q.v[i]) || 0 });
      }
      if (!out.length) throw new Error('empty series for ' + sym);
      return out;
    } catch (e) {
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

async function mt5Candles(tf, limit) {
  if (global.__FAST_MODE) throw new Error('fast mode');
  const hit = MT5_CACHE.get(tf);
  if (hit && Date.now() - hit.at < 1500) return hit.candles.slice(-limit);
  const u = MT5_URL + '/candles?tf=' + encodeURIComponent(tf) + '&n=' + Math.min(limit, 5000);
  const r = await fetch(u, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error('mt5 ' + r.status);
  const j = await r.json();
  if (!Array.isArray(j.candles) || !j.candles.length) throw new Error('mt5 empty');
  const out = j.candles.map((c) => ({ t: Math.round(c.t / 1000), o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v || 0 }));
  MT5_CACHE.set(tf, { at: Date.now(), candles: out });
  return out;
}
async function twelve(tf, limit) {
  if (global.__FAST_MODE) throw new Error('fast mode');
  const KEY = process.env.TWELVE_KEY;
  if (!KEY) throw new Error('no TWELVE_KEY');
  const M = { M1: '1min', M5: '5min', M15: '15min', M30: '30min', H1: '1h', H4: '4h', D1: '1day' };
  const u = 'https://api.twelvedata.com/time_series?symbol=XAU/USD' +
    '&interval=' + (M[tf] || '15min') + '&outputsize=' + Math.min(limit, 5000) +
    '&timezone=UTC&apikey=' + KEY;
  const r = await fetch(u, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error('twelve ' + r.status);
  const j = await r.json();
  if (j.status === 'error') throw new Error('twelve: ' + (j.message || 'error'));
  const v = j.values || [];
  if (!v.length) throw new Error('twelve empty');
  const out = v.map(function (x) {
    return { t: Math.floor(Date.parse(x.datetime.replace(' ', 'T') + 'Z') / 1000),
             o: +x.open, h: +x.high, l: +x.low, c: +x.close, v: 0 };
  }).filter(function (x) { return isFinite(x.t) && isFinite(x.o); });
  out.sort(function (a, b) { return a.t - b.t; }); while (out.length > 20 && out[out.length - 1].h === out[out.length - 1].l) out.pop();
  return out;
}

async function getCandles(symbol, tf = 'M15', limit = 300) {
  try { const _b = await mt5Candles(MT5_TF[tf], limit); if (_b && _b.length) return _b; } catch (e) { if(process.env.DEBUG_MARKET)console.warn('bridge failed: ' + e.message); } try { const _t = await twelve(tf, limit); if (_t && _t.length) return _t; } catch (e) { if(process.env.DEBUG_MARKET)console.warn('twelve failed: ' + e.message); }
  const key = symbol + '|' + tf;
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.candles.slice(-limit);

  const interval = BINT[tf] || '15m';
  let out = null;

  if (/USDT$/.test(symbol)) {
    out = await binanceKlines(symbol, interval, limit);
  } else if (symbol === 'XAUUSD') {
    if (MT5_TF[tf]) {
      try { out = await mt5Candles(MT5_TF[tf], limit); } catch (e) { if(process.env.DEBUG_MARKET)console.warn('MT5 failed: ' + e.message); }
    }
    if (!out) try {
      const raw = await binanceKlines('PAXGUSDT', interval, limit);
      const spot = await spotGold();
      const last = raw[raw.length - 1].c;
      const offset = spot > 0 && last > 0 ? spot - last : 0;
      out = shift(raw, offset);
    } catch (e) {
      if(process.env.DEBUG_MARKET)console.warn('PAXG failed, trying yahoo: ' + e.message);
    }
    if (!out) {
      const cands = ['XAUUSD=X', 'GC=F'];
      let err;
      for (const c of cands) {
        try { out = await yahoo(c, YINT[tf] || '15m'); break; } catch (e2) { err = e2; }
      }
      if (!out) throw err || new Error('no gold data');
    }
  } else {
    const cands = YMAP[symbol];
    if (!cands) throw new Error('unsupported symbol: ' + symbol);
    let err;
    for (const c of cands) {
      try { out = await yahoo(c, YINT[tf] || '15m'); break; } catch (e) { err = e; }
    }
    if (!out) throw err || new Error('no data for ' + symbol);
  }

  if (tf === 'H4' && symbol !== 'XAUUSD') out = aggregate(out, 4);
  out = out.slice(-Math.max(limit, 320));
  CACHE.set(key, { at: Date.now(), candles: out });
  return out.slice(-limit);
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
module.exports = { getCandles, spotGold, fastPrice };





