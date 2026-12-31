'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');

const pages = new Set(['/', '/dashboard', '/signals', '/history', '/statistics', '/analysis']);
const assets = { '/goldbot.css': 'text/css', '/goldbot.js': 'text/javascript', '/lwc.js': 'text/javascript', '/goldbot-analysis.js': 'text/javascript', '/goldbot-drawings.js': 'text/javascript' };
const frames = new Set(['M5', 'M15', 'H1', 'H4']);
const terminal = new Set(['win', 'loss', 'expired']);
const known = new Set(['pending', 'open', ...terminal]);
const rangeDays = new Set([7, 30, 90]);

function adminAuthorized(header, env = process.env) {
  if (!env.BASIC_PASS || typeof header !== 'string' || !/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(header)) return false;
  const expected = Buffer.from((env.BASIC_USER || 'admin') + ':' + env.BASIC_PASS);
  const supplied = Buffer.from(header.slice(6), 'base64');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function strategyName(value) {
  const level = typeof value === 'string' ? value.replace(/^(GOLDBOT V3|FVG-06|OB-CHoCH-MSS) \| /, '') : '';
  if (level === 'MSS research') return 'MSS + FVG';
  if (level === 'BPR research') return 'BPR';
  if (level === 'OB-CHoCH-MSS') return level;
  return /^(bull|bear) FVG$/.test(level) ? 'FVG-06' : null;
}

function publicOb(evidence) {
  const data = (Array.isArray(evidence) ? evidence[0] : evidence)?.setup_evidence;
  if (data?.kind !== 'OB-CHoCH-MSS') return null;
  const s = data.structure;
  const keys = [data.low, data.high, s?.choch_at, s?.choch_level, s?.mss_at, s?.mss_level];
  if (!keys.every(value => Number.isFinite(value) && value > 0) ||
      data.low >= data.high || s.choch_at >= s.mss_at) return null;
  return { low: data.low, high: data.high, chochAt: s.choch_at, chochLevel: s.choch_level,
    mssAt: s.mss_at, mssLevel: s.mss_level };
}

function safeSignal(row) {
  if (row.src !== 'scan' || row.sent !== true || row.symbol !== 'XAUUSD' ||
      !['BUY', 'SELL'].includes(row.verdict) || !known.has(row.status)) return null;
  const number = value => value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const at = number(row.at);
  if (!(at > 0)) return null;
  const minutes = number(row.valid_minutes);
  const strategy = strategyName(row.level_name);
  return { id: number(row.id), at, side: row.verdict, timeframe: typeof row.tf === 'string' ? row.tf.slice(0, 12) : '',
    status: row.status, entryLow: number(row.entry_low), entryHigh: number(row.entry_high),
    sl: number(row.sl), tp1: number(row.tp1), rr: number(row.rr_tp1),
    expiresAt: number(row.valid_until) ?? (minutes > 0 ? at + minutes * 60000 : null),
    filledAt: number(row.filled_at), closedAt: number(row.closed_at), resultR: number(row.result_r),
    strategy, ob: strategy === 'OB-CHoCH-MSS' ? publicOb(row.signal_evidence) : null,
    setup: typeof row.level_name === 'string' ? row.level_name.slice(0, 100) : '' };
}

const apiRoutes = new Set(['/api/price', '/api/dashboard/quote', '/api/dashboard/chart',
  '/api/dashboard/signals', '/api/news', '/api/cal']);
const MAX_UPSTREAM = 4;
const MAX_PEERS = 2048;
const QUOTE_LIVE_MS = 20000;
const PRICE_TTL_MS = 2000;
const QUOTE_RETRY_STEP_MS = 5000;
const CHART_TTL_MS = 30000;

function createDashboard({ directory, listSince, getCandles, getQuote, getNews, getCalendar, assessCandles, now = Date.now }) {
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
      const backoff = key === 'quote' ? Math.ceil(delay / QUOTE_RETRY_STEP_MS) * QUOTE_RETRY_STEP_MS : delay;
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
    if (!pages.has(route) && !asset && !data) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      json(res, 405, { error: 'Method not allowed' });
      return true;
    }
    if (!data) {
      const file = path.join(directory, asset ? route.slice(1) : 'goldbot-dashboard.html');
      const content = await fs.promises.readFile(file);
      res.writeHead(200, { 'Content-Type': (asset ? assets[route] : 'text/html') + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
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
    try {
      if (route === '/api/price' || route === '/api/dashboard/quote') {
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
        const { value: { candles, quality }, stale: failedRefresh, cachedAt } = await shared('chart:' + tf, CHART_TTL_MS, async () => {
          const rows = await getCandles('XAUUSD', tf, 200);
          const candles = [...new Map(rows.slice(-200).map(row => {
            const candle = { time: Number(row.t), open: Number(row.o), high: Number(row.h), low: Number(row.l), close: Number(row.c) };
            return [candle.time, candle];
          })).values()].filter(c => Object.values(c).every(Number.isFinite) && c.time > 0 &&
            c.time * 1000 <= now() && c.low > 0 && c.low <= Math.min(c.open, c.close) && c.high >= Math.max(c.open, c.close))
            .sort((a, b) => a.time - b.time);
          if (!candles.length) throw new Error('No valid market candles');
          return { candles, quality: assessCandles?.(rows.slice(-80)) };
        }, 86400000);
        const sourceAt = candles.at(-1).time * 1000;
        const frameMs = { M5: 300000, M15: 900000, H1: 3600000, H4: 14400000 }[tf];
        json(res, 200, { candles, quality, sourceAt, cachedAt, stale: failedRefresh || now() - sourceAt > 2 * frameMs });
      } else if (route === '/api/news' || route === '/api/cal') {
        const news = route === '/api/news';
        const { value, stale, cachedAt } = await shared(route, news ? 21600000 : 1800000,
          news ? getNews : getCalendar, 86400000);
        json(res, 200, { ...value, stale, cachedAt });
      } else {
        const days = Number(url.searchParams.get('days') || 30);
        if (!rangeDays.has(days)) { json(res, 400, { error: 'Unsupported reporting range' }); return true; }
        const { value: result } = await shared('signals:' + days, 20000, async () => {
          const cutoff = now() - days * 86400000;
          const rows = await listSince(cutoff);
          const signals = rows.map(safeSignal).filter(row => row && row.at >= cutoff)
            .sort((a, b) => b.at - a.at);
          const stats = { win: 0, loss: 0, expired: 0, open: 0, pending: 0, netR: 0, scored: 0 };
          const byStrategy = {};
          function count(row, total) {
            total[row.status]++;
            if (['win', 'loss'].includes(row.status) && row.resultR !== null) {
              total.netR += row.resultR;
              total.scored++;
            }
          }
          for (const row of signals) {
            count(row, stats);
            if (row.strategy) {
              byStrategy[row.strategy] ??= { win: 0, loss: 0, expired: 0, open: 0, pending: 0, netR: 0, scored: 0 };
              count(row, byStrategy[row.strategy]);
            }
          }
          return { signals, stats, byStrategy, days, limited: rows.length >= 1000 };
        });
        json(res, 200, result);
      }
    } catch {
      json(res, 503, route === '/api/price' || route === '/api/dashboard/quote'
        ? { price: null, at: null, sourceAt: null, stale: true, error: 'Dashboard data temporarily unavailable' }
        : { error: 'Dashboard data temporarily unavailable' });
    }
    return true;
  };
}

module.exports = { adminAuthorized, createDashboard };
