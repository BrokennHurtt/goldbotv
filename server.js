require('dotenv').config();
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');

function loadEnv() {
  const p = path.join(__dirname, '.env');
  try {
    if (!fs.existsSync(p)) return;
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    });
  } catch (e) {}
}
loadEnv();

const PUB = path.join(__dirname, 'public');
const { adminAuthorized, createDashboard } = require('./lib/dashboard-ui');
const analysisSessions = require('./lib/analysis-session').createAnalysisSessions();
const publicBridgeUrl = (process.env.MT5_URL || 'http://127.0.0.1:5001').replace(/\/+$/, '');
async function publicBridge(pathname) {
  const response = await fetch(publicBridgeUrl + pathname, { signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw new Error('Bridge unavailable');
  return response.json();
}
const publicDashboard = createDashboard({
  directory: PUB,
  btcMarket: require('./lib/btc-market'),
  listSince: since => require('./lib/store').listSince(since),
  listAnalytics: (since, until) => require('./lib/store').listPublishedAnalytics(since, until),
  getNews: () => require('./lib/news').getNews(),
  getCalendar: () => require('./lib/cal').get(),
  assessCandles: rows => require('./lib/quality').assess(rows),
  getQuote: () => publicBridge('/price'),
  getPairedQuote: () => publicBridge('/price/paired'),
  async getCandles(_symbol, tf, limit) {
    // Public chart requests must not draw from scanner/tracker provider credits.
    const query = new URLSearchParams({ tf, n: String(limit), tracker: '1' });
    const result = await publicBridge('/candles?' + query);
    if (result.error || result.source_symbol !== 'XAUUSD' || result.price_basis !== 'bid' ||
        !Array.isArray(result.candles)) throw new Error('Unexpected chart bridge response');
    return result.candles.slice(-limit).map(candle => ({ ...candle, t: Number(candle.t) / 1000 }));
  }
});
const publicReads = new Set(['/api/ping']);
const adminWrites = new Set(['/api/scan/start', '/api/scan/stop', '/api/scan/once', '/api/track']);
require('./lib/scanner-api').boot();
const PORT = Number(process.env.PORT || 3000);
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || '';
async function sbGet(path) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, Accept: 'application/json' }
  });
  if (!r.ok) throw new Error('sb ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : [];
}
async function sbWrite(path, method, body) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    method: method,
    headers: {
      apikey: SB_KEY,
      Authorization: 'Bearer ' + SB_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!r.ok) throw new Error('sb ' + r.status + ' ' + String(await r.text()).slice(0, 120));
  return true;
}

function logSignal(d) {
  try {
    if (!d || !d.signal) return;
    const s = d.signal;
    const p = s.pending;
    const v = String(s.verdict || '').toUpperCase();
    if (v === 'WAIT' && !p) return;
    const side = p ? (p.side === 'BUY_LIMIT' ? 'BUY_LIMIT' : 'SELL_LIMIT') : v;
    const row = {
      at: d.at || Date.now(),
      symbol: d.symbol || 'XAUUSD',
      tf: d.tf || 'M15',
      engine: d.engine || 'ai',
      verdict: side,
      entry_low: p ? p.entry_low : (s.entry && s.entry.low) || null,
      entry_high: p ? p.entry_high : (s.entry && s.entry.high) || null,
      sl: p ? p.stop_loss : (s.stop_loss || null),
      tp1: p ? p.tp1 : (s.tp1 || null),
      tp2: p ? p.tp2 : (s.tp2 || null),
      confidence: s.confidence != null ? s.confidence : null,
      valid_minutes: s.valid_minutes || 60,
      status: p ? 'pending' : 'open'
    };
    require('./lib/store').insertSignal(row).catch(function () {});
  } catch (e) {}
}

async function checkKey(code) {
  /* OPEN_MODE: bypass */ return { ok: true, plan: 'open', expires_at: '2099-01-01T00:00:00Z' };
  if (!code || !SB_URL || !SB_KEY) return null;
  try {
    const rows = await sbGet('access_keys?code=eq.' + encodeURIComponent(String(code).trim()) + '&select=code,plan,expires_at');
    if (!Array.isArray(rows) || !rows.length) return null;
    const k = rows[0];
    if (new Date(k.expires_at).getTime() < Date.now()) return null;
    return k;
  } catch (e) { return null; }
}

const DAILY_CAP = Number(process.env.DAILY_CAP || 60);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const CACHE = new Map();
const ANALYSIS_IN_FLIGHT = new Map();
const ANALYSIS_RECEIPTS = new Map();
const ADAPTIVE_FAILURES = new Map();
const ADAPTIVE_FAILURE_COOLDOWN_MS = 30000;
const ANALYSIS_RECEIPT_MS = 24 * 60 * 60 * 1000;
const MAX_ANALYSIS_RECEIPTS = 2048;
let callsToday = 0;
let dayStamp = new Date().toDateString();

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function body(req) {
  return new Promise((ok, no) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 15000000) req.destroy(); });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); } });
    req.on('error', no);
  });
}

const ANALYSIS_ERRORS = {
  AI_OUTPUT_LIMIT: [502, 'AI output token limit reached before a complete result was available.'],
  AI_INVALID_RESPONSE: [502, 'AI returned an incomplete or invalid response.'],
  AI_TIMEOUT: [504, 'AI request timed out.'],
  AI_PROVIDER_TIMEOUT: [504, 'The AI provider returned a gateway timeout.'],
  AI_PROVIDER_AUTH: [503, 'The AI provider refused authentication. Contact the Website administrator.'],
  MARKET_CLOSED: [503, 'Market is closed for the weekend. Try after reopening.'],
  MARKET_DATA_UNAVAILABLE: [503, 'Current market quote is unavailable. No AI request was sent.'],
  MARKET_DATA_STALE: [503, 'Market quote or candle timestamps are stale or inconsistent. No AI request was sent.'],
  AI_CONNECTION_INTERRUPTED: [502, 'Connection to the AI provider was interrupted.'],
  AI_PROVIDER_UNAVAILABLE: [503, 'AI provider is unavailable.'],
  AI_QUOTA: [429, 'AI provider quota exceeded.'],
  ANALYSIS_QUOTA: [429, 'Daily AI analysis quota exceeded.'],
  ANALYSIS_UNAVAILABLE: [503, 'Website analysis is unavailable.'],
  ANALYSIS_UNKNOWN: [404, 'The previous analysis result is unavailable.'],
  ANALYSIS_ID_INVALID: [400, 'Invalid analysis request ID.'],
  ANALYSIS_ID_CONFLICT: [409, 'Analysis request ID belongs to another symbol.']
};

function analysisError(code, billingUncertain = false) {
  const [status, error] = ANALYSIS_ERRORS[code];
  return { status, payload: { error, code, billingUncertain } };
}

function analysisRequestId(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : null;
}

function beginAnalysis(symbol, requestId, cachedData) {
  const started = Date.now();
  const operation = { symbol, requestId, finishedAt: null };
  ANALYSIS_IN_FLIGHT.set(symbol, operation);
  operation.promise = (async () => {
    try {
      if (cachedData) {
        if (symbol === 'BTCUSDT') await require('./lib/analyze').loadBtcMarket();
        else await require('./lib/analyze').checkWebsiteMarket(symbol);
        return { status: 200, payload: cachedWebsitePreview(cachedData, Date.now()) };
      }
      const ai = require('./lib/analyze');
      const data = symbol === 'BTCUSDT' ? await ai.analyzeBtc({ requestId }) : process.env.WEBSITE_AI_ADAPTIVE === '1'
        ? await ai.analyzeAdaptive(symbol, { requestId })
        : await ai.analyze(symbol, null, { requestId });
      const result = { status: 200, payload: data };
      CACHE.set(symbol, { at: Date.now(), data, requestId });
      return result;
    } catch (error) {
      const code = Object.hasOwn(ANALYSIS_ERRORS, error?.code) ? error.code : 'ANALYSIS_UNAVAILABLE';
      return analysisError(code, error?.billingUncertain === true);
    }
  })().then(result => {
    operation.result = result;
    operation.finishedAt = Date.now();
    ANALYSIS_IN_FLIGHT.delete(symbol);
    if ((symbol === 'BTCUSDT' || process.env.WEBSITE_AI_ADAPTIVE === '1') && result.payload.billingUncertain)
      ADAPTIVE_FAILURES.set(symbol, operation);
    console.log('[website-ai-operation]', JSON.stringify({
      requestId, httpStatus: result.status, errorCode: result.payload.code,
      latencyMs: operation.finishedAt - started
    }));
    return result;
  });
  return operation;
}

function sendAnalysis(res, requestId, outcome, reuse, originalRequestId) {
  console.log('[website-ai-delivery]', JSON.stringify({
    requestId, originalRequestId, httpStatus: outcome.status,
    errorCode: outcome.payload.code, reuse, disconnected: res.destroyed
  }));
  if (res.destroyed || res.writableEnded) return;
  return send(res, outcome.status, { ...outcome.payload, requestId });
}

function historicalReceipt(outcome) {
  return outcome.status === 200
    ? { ...outcome, payload: { ...outcome.payload, historical: true } } : outcome;
}

function cachedWebsitePreview(data, now) {
  const signal = data.signal;
  if (signal && Object.hasOwn(signal, 'trade_plan')) {
    return {
      ...data,
      cached: true,
      historical: true,
      signal: {
        ...signal,
        verdict: 'WAIT',
        trade_plan: null,
        rationale: 'Cached adaptive analysis is historical. No active setup.'
      }
    };
  }
  const executable = signal?.pending || ['BUY', 'SELL'].includes(signal?.verdict);
  if (!executable) return { ...data, cached: true, historical: true };
  const validUntil = (signal.pending || signal).valid_until;
  const expired = !Number.isFinite(validUntil) || validUntil <= now;
  // The Website bridge does not identify an authoritative broker session.
  // A cache hit must never re-publish an earlier executable order as live.
  return { ...data, cached: true, historical: true, signal: {
    ...signal, verdict: 'WAIT', pending: null, entry: { low: 0, high: 0, type: 'limit' },
    entry_low: 0, entry_high: 0, sl: 0, stop_loss: 0, tp1: 0, tp2: 0, rr_tp1: 0, rr_tp2: 0,
    invalidation: '', engines_agree: false, tp1_adjusted: false,
    rationale: expired ? 'Cached analysis has expired. No executable setup.' :
      'Cached analysis is historical. No executable setup was reissued.'
  } };
}

function lookupAnalysis(req, res) {
  const requestId = analysisRequestId(req.headers['x-analysis-request-id']);
  const operation = ANALYSIS_RECEIPTS.get(requestId);
  if (!requestId) return sendAnalysis(res, undefined, analysisError('ANALYSIS_ID_INVALID'), 'lookup');
  if (!operation || (operation.finishedAt !== null && Date.now() - operation.finishedAt >= ANALYSIS_RECEIPT_MS))
    return sendAnalysis(res, requestId, analysisError('ANALYSIS_UNKNOWN', true), 'lookup');
  const requestedSymbol = new URL(req.url || '/', 'http://local').searchParams.get('symbol');
  if (requestedSymbol && requestedSymbol !== operation.symbol)
    return sendAnalysis(res, requestId, analysisError('ANALYSIS_ID_CONFLICT'), 'lookup');
  const outcome = operation.result || { status: 202, payload: { processing: true } };
  return sendAnalysis(res, requestId, historicalReceipt(outcome), 'lookup', operation.requestId);
}

async function websiteAnalysis(req, res, symbol) {
  const supplied = req.headers['x-analysis-request-id'];
  const requestId = supplied === undefined ? randomUUID() : analysisRequestId(supplied);
  if (!requestId) return sendAnalysis(res, undefined, analysisError('ANALYSIS_ID_INVALID'), 'new');

  for (const [id, operation] of ANALYSIS_RECEIPTS) {
    if (operation.finishedAt !== null && Date.now() - operation.finishedAt >= ANALYSIS_RECEIPT_MS)
      ANALYSIS_RECEIPTS.delete(id);
  }
  const previous = ANALYSIS_RECEIPTS.get(requestId);
  if (previous) {
    if (previous.symbol !== symbol) return sendAnalysis(res, requestId, analysisError('ANALYSIS_ID_CONFLICT'), 'receipt');
    return sendAnalysis(res, requestId, historicalReceipt(await previous.promise), 'receipt', previous.requestId);
  }
  if (ANALYSIS_RECEIPTS.size >= MAX_ANALYSIS_RECEIPTS)
    return sendAnalysis(res, requestId, analysisError('ANALYSIS_UNAVAILABLE'), 'capacity');

  const active = ANALYSIS_IN_FLIGHT.get(symbol);
  if (active) {
    ANALYSIS_RECEIPTS.set(requestId, active);
    return sendAnalysis(res, requestId, await active.promise, 'in-flight', active.requestId);
  }

  const failed = ADAPTIVE_FAILURES.get(symbol);
  if (failed) {
    if (Date.now() - failed.finishedAt < ADAPTIVE_FAILURE_COOLDOWN_MS) {
      ANALYSIS_RECEIPTS.set(requestId, failed);
      return sendAnalysis(res, requestId, failed.result, 'failure-cooldown', failed.requestId);
    }
    ADAPTIVE_FAILURES.delete(symbol);
  }

  const force = /[?&]force=1(?:&|$)/.test(req.url);
  const hit = CACHE.get(symbol);
  if (!force && hit && Date.now() - hit.at < 300000) {
    const operation = beginAnalysis(symbol, requestId, hit.data);
    ANALYSIS_RECEIPTS.set(requestId, operation);
    return sendAnalysis(res, requestId, await operation.promise, 'cache', hit.requestId);
  }

  const today = new Date().toDateString();
  if (today !== dayStamp) { dayStamp = today; callsToday = 0; }
  if (callsToday >= DAILY_CAP) return sendAnalysis(res, requestId, analysisError('ANALYSIS_QUOTA'), 'quota');
  callsToday++;
  const operation = beginAnalysis(symbol, requestId);
  ANALYSIS_RECEIPTS.set(requestId, operation);
  return sendAnalysis(res, requestId, await operation.promise, 'new');
}

const TF_MAP = { '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  let pathname = u.pathname === '/' ? '/index.html' : u.pathname;
  if (pathname === '/photo') pathname = '/photo.html';

  try {
    if (await publicDashboard(req, res, u)) return;
    const publicRead = publicReads.has(pathname);
    if (publicRead && req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return send(res, 405, { error: 'Method not allowed' });
    }
    if (pathname === '/api/analysis-session') {
      if (!analysisSessions.sameOrigin(req)) return send(res, 403, { error: 'Cross-site request rejected' });
      if (req.method === 'GET') return send(res, 200, { active: analysisSessions.active(req, process.env.BASIC_PASS) });
      if (req.method === 'DELETE') {
        analysisSessions.logout(req, res);
        return send(res, 200, { active: false });
      }
      res.setHeader('Allow', 'GET, DELETE');
      return send(res, 405, { error: 'Method not allowed' });
    }
    const basic = adminAuthorized(req.headers.authorization, process.env);
    const analysisRoute = analysisSessions.authorizedRoute(pathname, req.method);
    const session = analysisRoute && analysisSessions.active(req, process.env.BASIC_PASS);
    if (!publicRead && !basic && !session) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="pujix", charset="UTF-8"', 'Cache-Control': 'no-store' });
      return res.end('Auth required');
    }
    if (adminWrites.has(pathname) && req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'Method not allowed' });
    }
    if (!publicRead && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
      return send(res, 403, { error: 'Cross-site request rejected' });
    }
    if (analysisRoute && basic && !session) analysisSessions.issue(req, res);
    if (analysisRoute && session) res.setHeader('X-Goldbot-Session', 'active');
    if (pathname === '/api/dbg') {
      const out = {};
      try {
        const r1 = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=15m&range=1d',
          { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' } });
        out.yahoo_status = r1.status;
        const t1 = await r1.text();
        out.yahoo_len = t1.length;
        out.yahoo_head = t1.slice(0, 260);
      } catch (e) { out.yahoo_err = e.message; }
      try {
        const r2 = await fetch('http://127.0.0.1:5001/price');
        out.bridge_status = r2.status;
        out.bridge_body = (await r2.text()).slice(0, 260);
      } catch (e) { out.bridge_err = e.message; }
      try {
        const r3 = await fetch('http://127.0.0.1:5001/chart?symbol=XAUUSD&tf=M15');
        out.chart_status = r3.status;
        out.chart_body = (await r3.text()).slice(0, 260);
      } catch (e) { out.chart_err = e.message; }
      return send(res, 200, out);
    }
if (pathname === '/api/yh') {
      const out = { tests: [] };
      const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
      const urls = [
        'https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=15m&range=5d',
        'https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=15m&range=1d',
        'https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1h&range=1mo',
        'https://query1.finance.yahoo.com/v8/finance/chart/XAUUSD=X?interval=15m&range=5d'
      ];
      for (const u of urls) {
        const o = { u: u.replace('https://query1.finance.yahoo.com/v8/finance/chart/', '') };
        try {
          const r = await fetch(u, { headers: { 'User-Agent': UA2, accept: 'application/json' } });
          o.status = r.status;
          const j = await r.json();
          const rr = j && j.chart && j.chart.result && j.chart.result[0];
          o.hasResult = !!rr;
          if (rr) {
            o.ts = (rr.timestamp || []).length;
            const q = (rr.indicators && rr.indicators.quote && rr.indicators.quote[0]) || {};
            o.oLen = (q.o || []).length;
            o.firstO = (q.o || []).slice(0, 3);
            o.mkt = rr.meta && rr.meta.regularMarketPrice;
          } else {
            o.errBody = JSON.stringify(j).slice(0, 160);
          }
        } catch (e) { o.err = e.message; }
        out.tests.push(o);
      }
      return send(res, 200, out);
    }
if (pathname === '/api/blog') { try { const t = require('fs').readFileSync('/tmp/bridge.log','utf8'); return send(res, 200, { log: t.slice(-4000) }); } catch (e) { return send(res, 200, { err: e.message }); } }
    if (pathname === '/api/prompt') { try { return send(res, 200, { p: require('fs').readFileSync('/tmp/prompt.txt','utf8') }); } catch (e) { return send(res, 200, { err: e.message }); } }
    if (pathname === '/api/news2') { if (global.N2 && Date.now() - global.N2.at < 300000) return send(res, 200, global.N2.v); try { const K = process.env.FINNHUB_KEY; if (!K) return send(res, 200, { items: [], note: 'no FINNHUB_KEY' }); const rr = await fetch('https://finnhub.io/api/v1/news?category=general&token=' + K); const arr = await rr.json(); const items = (Array.isArray(arr) ? arr : []).slice(0, 40).map(function (x) { return { t: x.headline, img: x.image, url: x.url, src: x.source, at: (x.datetime || 0) * 1000 }; }); const out = { items: items, note: items.length ? '' : 'no news' }; global.N2 = { at: Date.now(), v: out }; return send(res, 200, out); } catch (e) { return send(res, 200, { items: [], note: e.message }); } }
      if (pathname === '/scanner.html' || pathname === '/scanner') {
    try {
      const html = require('fs').readFileSync(require('path').join(__dirname, 'public', 'scanner.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) { return send(res, 404, { error: 'scanner.html missing' }); }
  }
  if (pathname.indexOf('/api/scanner') === 0) { return require('./lib/scanner-api').handle(req, res, pathname, null, send, checkKey); }
  if (pathname.indexOf('/api/scalp') === 0) { return require('./lib/scalp-route').handle(req, res, pathname, null, send, checkKey).catch(function (e) { try { send(res, 500, { error: 'scalp: ' + e.message }); } catch (x) {} }); }
  if (pathname === '/api/auth') { const _k = await checkKey(req.headers['x-access-key']); return send(res, 200, _k ? { ok: true, plan: _k.plan, exp: _k.expires_at } : { ok: false }); }
    if ((pathname === '/api/analyze' || pathname === '/api/analyze-photo') && !(await checkKey(req.headers['x-access-key']))) return send(res, 401, { error: 'key required' });
    if (pathname === '/api/request-key' && req.method === 'POST') { const _em = String(u.searchParams.get('email') || '').slice(0, 120); if (!_em || _em.indexOf('@') < 0) return send(res, 400, { ok: false }); try { const _tk = process.env.BOT_TOKEN; const _ch = process.env.ADMIN_CHAT_ID; if (_tk && _ch) { const _msg = 'New key request' + String.fromCharCode(10,10) + 'email: ' + _em + String.fromCharCode(10) + 'time: ' + new Date().toISOString() + String.fromCharCode(10,10) + '/newkey 1d'; await fetch('https://api.telegram.org/bot' + _tk + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: _ch, text: _msg }) }); } return send(res, 200, { ok: true }); } catch (e) { return send(res, 200, { ok: false, err: e.message }); } }
      if (pathname === '/api/quality') {
    try {
      const qq = new URL(req.url, 'http://x').searchParams;
      const qs = qq.get('symbol') || 'XAUUSD';
      const qt = qq.get('tf') || 'M15';
      const qc = await require('./lib/market').getCandles(qs, qt, 80);
      const qr = require('./lib/quality').assess(qc);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(qr));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

if (pathname === '/api/ping') return send(res, 200, { ok: true });

if (pathname.indexOf('/api/scan') === 0) {
  return require('./lib/scanner-api').handle(req, res, pathname, u, send);
}

if (pathname === '/api/free') {
  const _s = (u.searchParams.get('symbol') || 'XAUUSD').toUpperCase();
  const _t = (u.searchParams.get('tf') || 'M15').toUpperCase();
  try {
    const out = await require('./lib/free').analyzeFree(_s, _t);
    out.engine = 'free';
    logSignal(out);
    return send(res, 200, out);
  } catch (e) {
    return send(res, 500, { error: 'free: ' + String((e && e.message) || e) });
  }
}

if (pathname === '/api/flip') {
  if (req.method === 'GET') return send(res, 200, { fastFlip: String(process.env.FAST_FLIP || '') === '1' });
  try {
    const b = await body(req);
    const on = (b && (b.on === true || b.on === 1 || b.on === '1'));
    process.env.FAST_FLIP = on ? '1' : '0';
    return send(res, 200, { ok: true, fastFlip: on });
  } catch (e) {
    return send(res, 500, { error: 'flip: ' + String((e && e.message) || e) });
  }
}

if (pathname === '/api/track') {
  try {
    const tr = await require('./lib/tracker').updateOpen();
    return send(res, 200, tr);
  } catch (e) {
    return send(res, 500, { error: 'track: ' + String((e && e.message) || e) });
  }
}

    if (pathname === '/api/export') {
      try {
        const days = Math.min(365, Math.max(1, parseInt(u.searchParams.get('days')) || 90));
        const since = Date.now() - days * 86400000;
        const rows = await require('./lib/store').listSince(since);
        const only = u.searchParams.get('src') || 'scan';
        const list = (rows || [])
          .filter(function (r) { return (only === 'all' || String(r.src || '') === only) && (r.src !== 'scan' || r.sent === true); })
          .sort(function (a, b) { return Number(a.at) - Number(b.at); });
        const report = require('./lib/report').buildReport(list, days);
        res.writeHead(200, {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': 'attachment; filename="goldbot-24-7-' + new Date().toISOString().slice(0,10) + '.xlsx"',
          'content-length': report.length
        });
        return res.end(report);
      } catch (e) {
        return send(res, 500, { error: e.message });
      }
    }

if (pathname === '/api/stats') {
  try {
    const days = Math.min(365, Math.max(1, parseInt(u.searchParams.get('days')) || 30));
    const since = Date.now() - days * 86400000;
    const rows = (await require('./lib/store').listSince(since) || []).filter(function (r) { return r.src === 'scan' && r.sent === true; });
    const out = {};
    rows.forEach(function (x) {
      const e = String(x.engine || 'ai');
      if (!out[e]) out[e] = { win: 0, loss: 0, open: 0, pending: 0, expired: 0 };
      const st = String(x.status || '');
      if (st === 'win') out[e].win++;
      else if (st === 'loss') out[e].loss++;
      else if (st === 'open') out[e].open++;
      else if (st === 'pending') out[e].pending++;
      else if (st === 'expired') out[e].expired++;
    });
    Object.keys(out).forEach(function (e) {
      const o = out[e];
      const d2 = o.win + o.loss;
      o.winrate = d2 ? Math.round(o.win / d2 * 100) : null;
    });
    return send(res, 200, { days: days, engines: out });
  } catch (e) {
    return send(res, 500, { error: 'stats: ' + String((e && e.message) || e) });
  }
}

if (pathname === '/api/chart') {
      const s = (u.searchParams.get('symbol') || 'XAUUSD').toUpperCase();
      const _tfRaw = (u.searchParams.get('tf') || '15m').toLowerCase();
      const tf = TF_MAP[_tfRaw] || TF_MAP[_tfRaw.slice(1) + _tfRaw.charAt(0)] || 'M15';
      const _n = Math.min(300, Math.max(2, parseInt(u.searchParams.get('n') || '300', 10) || 300));
      const candles = await require('./lib/market').getCandles(s, tf, _n);
      return send(res, 200, { candles: candles });
    }

    if (pathname === '/api/analyze' && req.method === 'GET') return lookupAnalysis(req, res);

    if (pathname === '/api/analyze' && req.method === 'POST') {
      const rb = await body(req);
      const s = (rb.symbol || 'XAUUSD').toUpperCase();
      const img = rb.image || null;
      if (!img) return websiteAnalysis(req, res, s);
      if (s === 'BTCUSDT') return send(res, 400, { error: 'Use BTC Market Analysis for BTCUSDT' });

      const today = new Date().toDateString();
      if (today !== dayStamp) { dayStamp = today; callsToday = 0; }
      if (callsToday >= DAILY_CAP) return send(res, 429, { error: 'daily cap reached (' + DAILY_CAP + ')' });

      callsToday++;
      const data = await require('./lib/analyze').analyze(s, img, { textOnly: (await require('./lib/quality').assess(await require('./lib/market').getCandles(s, 'M15', 80))).level === 'choppy' });
      return send(res, 200, data);
    }

    const f = path.join(PUB, path.normalize(pathname).replace(/^[/\\]+/, ''));
if (pathname === '/api/chat' && req.method === 'POST') {
  try {
    const body = await readBody(req);
    const payload = JSON.parse(body || '{}');
    const r = await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        authorization: 'Bearer ' + process.env.ANTHROPIC_AUTH_TOKEN
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        messages: [{ role: 'user', content: String(payload.message || '') }]
      })
    });
    const data = await r.json();
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: data?.content?.[0]?.text ?? '', usage: data?.usage }));
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
  return;
}
    if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    console.error('ERR ' + u.pathname + ' -> ' + e.message);
    send(res, 500, { error: e.message });
  }
}).listen(PORT, () => console.log('http://localhost:' + PORT));


const _telegram = require('./lib/telegram');

if (process.env.TELEGRAM_WORKER !== '0') {
  _telegram.start();
}

const _trk = require('./lib/tracker');
setInterval(function () {
  _trk.updateOpen().catch(function (e) {
    console.error('[tracker scheduler]', e.message);
  });
}, 5000);






function readBody(req) {
  return new Promise((res, rej) => {
    let d = '';
    req.on('data', c => (d += c));
    req.on('end', () => res(d));
    req.on('error', rej);
  });
}







