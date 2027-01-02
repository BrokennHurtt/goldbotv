'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');

const pages = new Set(['/', '/dashboard', '/signals', '/history', '/statistics', '/analysis']);
const assets = { '/goldbot-brand-16.png': 'image/png', '/goldbot-brand-32.png': 'image/png', '/goldbot-brand-48.png': 'image/png', '/goldbot-brand-180.png': 'image/png', '/goldbot.css': 'text/css', '/goldbot.js': 'text/javascript', '/lwc.js': 'text/javascript', '/goldbot-analysis.js': 'text/javascript', '/goldbot-drawings.js': 'text/javascript' };
const frames = new Set(['M5', 'M15', 'H1', 'H4']);
Object.assign(assets, {
  '/goldbot-statistics.js': 'text/javascript',
  '/plusjakartasans.ttf': 'font/ttf',
  '/inter.ttf': 'font/ttf',
});
const terminal = new Set(['win', 'loss', 'expired']);
const known = new Set(['pending', 'open', ...terminal]);
const rangeDays = new Set([7, 30, 90]);

function adminAuthorized(header, env = process.env) {
  if (!env.BASIC_PASS || typeof header !== 'string' || !/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(header)) return false;
  const expected = Buffer.from((env.BASIC_USER || 'admin') + ':' + env.BASIC_PASS);
  const supplied = Buffer.from(header.slice(6), 'base64');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function safeSignal(row) {
  if (row.src !== 'scan' || row.sent !== true || row.symbol !== 'XAUUSD' ||
      !['BUY', 'SELL'].includes(row.verdict) || !known.has(row.status)) return null;
  const number = value => value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const at = number(row.at);
  if (!(at > 0)) return null;
  const minutes = number(row.valid_minutes);
  return { id: number(row.id), at, side: row.verdict, timeframe: typeof row.tf === 'string' ? row.tf.slice(0, 12) : '',
    status: row.status, entryLow: number(row.entry_low), entryHigh: number(row.entry_high),
    sl: number(row.sl), tp1: number(row.tp1), rr: number(row.rr_tp1),
    expiresAt: number(row.valid_until) ?? (minutes > 0 ? at + minutes * 60000 : null),
    filledAt: number(row.filled_at), closedAt: number(row.closed_at), resultR: number(row.result_r),
    setup: typeof row.level_name === 'string' ? row.level_name.slice(0, 100) : '' };
}

const apiRoutes = new Set(['/api/price', '/api/dashboard/quote', '/api/dashboard/chart',
  '/api/dashboard/signals', '/api/dashboard/statistics', '/api/news', '/api/cal']);
const MAX_UPSTREAM = 4;
const MAX_PEERS = 2048;
const QUOTE_LIVE_MS = 20000;
const PRICE_TTL_MS = 2000;
const QUOTE_RETRY_STEP_MS = 5000;
const CHART_TTL_MS = 30000;

function marketSchedule(at) {
  // Exness 2026 New Year schedule for XAUUSD. Keep exceptional windows date-bounded.
  if (at >= Date.UTC(2026, 11, 31, 21, 58) && at < Date.UTC(2027, 0, 3, 23, 1, 30)) return 'closed';
  if (at >= Date.UTC(2027, 0, 3, 23, 1, 30) && at < Date.UTC(2027, 0, 3, 23, 5)) return 'unavailable';
  const time = new Date(at);
  const day = time.getUTCDay();
  const hour = time.getUTCHours();
  // Conservative normal weekend interval, valid in both seasonal schedules.
  if ((day === 5 && hour >= 22) || day === 6 || (day === 0 && hour < 22)) return 'closed';
  return null;
}

function createDashboard({ directory, listSince, listAnalytics, getCandles, getQuote, getPairedQuote, btcMarket, getNews, getCalendar, assessCandles, now = Date.now }) {
  // Keys come only from the fixed route, timeframe and period allowlists.
  const cache = new Map();
  const inflight = new Map();
  const peers = new Map();
  const total = { at: now(), tokens: 200 };

  function refill(bucket, at, burst, perMinute) {
    bucket.tokens = Math.min(burst, bucket.tokens + Math.max(0, at - bucket.at) * perMinute / 60000);
    bucket.at = at;
  }

  function allow(req) {
    const at = now();
    const id = req.socket?.remoteAddress || 'unknown';
    let peer = peers.get(id);
    if (!peer) {
      if (peers.size >= MAX_PEERS) {
        const oldest = peers.keys().next().value;
        if (at - peers.get(oldest).at < 60000) return false;
        peers.delete(oldest);
      }
      peer = { at, tokens: 40 };
    }
    peers.delete(id);
    peers.set(id, peer);
    refill(peer, at, 40, 180);
    refill(total, at, 200, 1800);
    if (peer.tokens < 1 || total.tokens < 1) return false;
    peer.tokens--;
    total.tokens--;
    return true;
  }

  async function shared(key, ttl, load, staleFor = 0) {
    const state = cache.get(key) || { at: 0, failures: 0, retryAt: 0 };
    const at = now();
    const retained = () => {
      if (state.value !== undefined && now() - state.at <= staleFor) {
        return { value: state.value, stale: true, cachedAt: state.at };
      }
      throw new Error('Dashboard data unavailable');
    };
    const fresh = () => ({ value: state.value, stale: false, cachedAt: state.at });
    if (state.value !== undefined && at - state.at < ttl) return fresh();
    if (inflight.has(key)) return inflight.get(key);
    if (at < state.retryAt || inflight.size >= MAX_UPSTREAM) return retained();

    cache.set(key, state);
    let timer;
    const task = Promise.resolve().then(load).then(value => {
      Object.assign(state, { value, at: now(), failures: 0, retryAt: 0 });
      return fresh();
    }, () => {
      state.failures++;
      const delay = Math.min(30000, 2000 * 2 ** Math.min(state.failures - 1, 4));
      // Preserve the old quote poll's retry cadence even when the UI polls faster.
      const backoff = key === 'quote' || key === 'paired-quote'
        ? Math.ceil(delay / QUOTE_RETRY_STEP_MS) * QUOTE_RETRY_STEP_MS : delay;
      state.retryAt = now() + backoff;
      return retained();
    }).finally(() => {
      clearTimeout(timer);
      inflight.delete(key);
    });
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        try { resolve(retained()); } catch (error) { reject(error); }
      }, 12000);
      timer.unref?.();
    });
    // A response can time out while its upstream operation is still running.
    // Keep the shared key and concurrency slot until that operation settles.
    const result = Promise.race([task, timeout]);
    inflight.set(key, result);
    return result;
  }

  const json = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(data));
  };

  return async function dashboard(req, res, url) {
    const route = url.pathname;
    const asset = Object.hasOwn(assets, route);
    const data = apiRoutes.has(route);
    const wantsPair = route === '/api/dashboard/quote' && url.searchParams.get('paired') === '1' && getPairedQuote;
    if (!pages.has(route) && !asset && !data) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      json(res, 405, { error: 'Method not allowed' });
      return true;
    }
    if (!data) {
      const file = path.join(directory, asset ? route.slice(1) : 'goldbot-dashboard.html');
      const content = await fs.promises.readFile(file);
      res.writeHead(200, { 'Content-Type': (asset && assets[route] === 'image/png') ? 'image/png' : (asset ? assets[route] : 'text/html') + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; " + ((route === '/' || route === '/dashboard') && url.searchParams.get('symbol') === 'BTCUSDT'
          ? "connect-src 'self' wss://data-stream.binance.vision; " : "") + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        'Cache-Control': asset ? 'public, max-age=300' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : content);
      return true;
    }
    if (req.method === 'HEAD') { res.writeHead(200, { 'Cache-Control': 'no-store' }); res.end(); return true; }
    if (!allow(req)) {
      res.setHeader('Retry-After', '1');
      json(res, 429, { error: 'Too many dashboard requests' });
      return true;
    }
    const isMarket = route === '/api/price' || route === '/api/dashboard/quote' || route.endsWith('/chart');
    const symbol = isMarket && btcMarket && url.searchParams.get('symbol') === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
    try {
      if (symbol === 'BTCUSDT' && !route.endsWith('/chart')) {
        const { value } = await shared('quote:BTCUSDT', PRICE_TTL_MS, () => btcMarket.quote());
        if (now() - value.at > QUOTE_LIVE_MS) throw new Error('Stale BTC quote');
        json(res, 200, value);
      } else if (wantsPair) {
        const schedule = marketSchedule(now());
        if (schedule) {
          json(res, schedule === 'closed' ? 200 : 503, { marketState: schedule, stale: true });
          return true;
        }
        const { value: pair } = await shared('paired-quote', PRICE_TTL_MS, async () => {
          const quote = await getPairedQuote();
          const { bid, ask, sourceAt } = quote;
          const age = now() - sourceAt;
          if (quote.symbol !== 'XAUUSD' || quote.source !== 'exness_ws' ||
              !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid ||
              !Number.isSafeInteger(sourceAt) || age < 0 || age > QUOTE_LIVE_MS) {
            throw new Error('No fresh paired quote');
          }
          return { bid, ask, price: bid, at: sourceAt, sourceAt };
        });
        const age = now() - pair.sourceAt;
        if (age < 0 || age > QUOTE_LIVE_MS || marketSchedule(now())) throw new Error('No fresh paired quote');
        json(res, 200, { ...pair, stale: false, marketState: 'open' });
      } else if (route === '/api/price' || route === '/api/dashboard/quote') {
        const { value, stale: failedRefresh } = await shared('quote', PRICE_TTL_MS, async () => {
          const quote = await getQuote();
          const price = Number(quote.price), at = Number(quote.ts) * 1000;
          if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(at) || at <= 0 ||
              at > now() || now() - at > QUOTE_LIVE_MS) {
            throw new Error('No fresh market quote');
          }
          return { price, at };
        }, 15 * 60000);
        const age = now() - value.at;
        const stale = failedRefresh || age > QUOTE_LIVE_MS;
        // Older dashboard clients infer live from at within twenty seconds.
        // Always retain the provider timestamp in sourceAt.
        json(res, 200, { price: value.price, at: stale && age <= QUOTE_LIVE_MS ? null : value.at,
          sourceAt: value.at, stale });
      } else if (route.endsWith('/chart')) {
        const tf = url.searchParams.get('tf') || 'M15';
        if (!frames.has(tf)) { json(res, 400, { error: 'Unsupported timeframe' }); return true; }
        const { value: { candles, quality }, stale: failedRefresh, cachedAt } = await shared(symbol === 'BTCUSDT' ? 'chart:BTCUSDT:' + tf : 'chart:' + tf, CHART_TTL_MS, async () => {
          const rows = symbol === 'BTCUSDT' ? await btcMarket.candles(tf) : await getCandles('XAUUSD', tf, 200);
          const candles = [...new Map(rows.slice(-200).map(row => {
            const candle = { time: Number(row.t), open: Number(row.o), high: Number(row.h), low: Number(row.l), close: Number(row.c),
              ...(symbol === 'BTCUSDT' ? { volume: Number(row.v) } : {}) };
            return [candle.time, candle];
          })).values()].filter(c => Object.values(c).every(Number.isFinite) && c.time > 0 &&
            c.time * 1000 <= now() && c.low > 0 && c.low <= Math.min(c.open, c.close) && c.high >= Math.max(c.open, c.close))
            .sort((a, b) => a.time - b.time);
          if (!candles.length) throw new Error('No valid market candles');
          return { candles, quality: assessCandles?.(rows.slice(-80)) };
        }, 86400000);
        const sourceAt = candles.at(-1).time * 1000;
        const frameMs = { M5: 300000, M15: 900000, H1: 3600000, H4: 14400000 }[tf];
        json(res, 200, { ...(symbol === 'BTCUSDT' ? { symbol } : {}), candles, quality, sourceAt, cachedAt, stale: failedRefresh || now() - sourceAt > 2 * frameMs });
      } else if (route === '/api/news' || route === '/api/cal') {
        const news = route === '/api/news';
        const { value, stale, cachedAt } = await shared(route, news ? 21600000 : 1800000,
          news ? getNews : getCalendar, 86400000);
        json(res, 200, { ...value, stale, cachedAt });
      } else if (route === '/api/dashboard/statistics') {
        const period = url.searchParams.get('period') || '30';
        if (!['7', '30', '90', 'all'].includes(period)) {
          json(res, 400, { error: 'Unsupported reporting range' });
          return true;
        }
        const { value } = await shared('analytics:' + period, 60000, async () => {
          const asOf = now();
          const cutoff = period === 'all' ? 0 : asOf - Number(period) * 86400000;
          const rows = await listAnalytics(cutoff, asOf);
          const signals = rows.map(safeSignal).filter(row => row && row.at >= cutoff && row.at <= asOf)
            .map(({ id, at, side, status, filledAt, closedAt, resultR }) =>
              ({ id, at, side, status, filledAt, closedAt, resultR }));
          return { period, asOf, signals };
        });
        json(res, 200, value);
      } else {
        const days = Number(url.searchParams.get('days') || 30);
        if (!rangeDays.has(days)) { json(res, 400, { error: 'Unsupported reporting range' }); return true; }
        const { value: result } = await shared('signals:' + days, 20000, async () => {
          const cutoff = now() - days * 86400000;
          const rows = await listSince(cutoff);
          const signals = rows.map(safeSignal).filter(row => row && row.at >= cutoff)
            .sort((a, b) => b.at - a.at);
          const stats = { win: 0, loss: 0, expired: 0, open: 0, pending: 0, netR: 0, scored: 0 };
          for (const row of signals) {
            stats[row.status]++;
            if (['win', 'loss'].includes(row.status) && row.resultR !== null) {
              stats.netR += row.resultR;
              stats.scored++;
            }
          }
          return { signals, stats, days, limited: rows.length >= 1000 };
        });
        json(res, 200, result);
      }
    } catch {
      json(res, 503, route === '/api/price' || route === '/api/dashboard/quote'
        ? { price: null, at: null, sourceAt: null, stale: true, error: 'Dashboard data temporarily unavailable',
          ...(wantsPair ? { marketState: 'unavailable' } : {}) }
        : { error: 'Dashboard data temporarily unavailable' });
    }
    return true;
  };
}

module.exports = { adminAuthorized, createDashboard };
