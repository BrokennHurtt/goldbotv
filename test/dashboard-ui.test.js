'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const test = require('node:test');
const { createDashboard } = require('../lib/dashboard-ui');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const requireFromServer = createRequire(path.join(root, 'server.js'));
const auth = 'Basic ' + Buffer.from('admin:fixture-password').toString('base64');
const now = Date.now();
const row = { id: 1, at: now, symbol: 'XAUUSD', src: 'scan', sent: true, verdict: 'BUY',
  status: 'win', entry_low: 3100, entry_high: 3101, sl: 3090, tp1: 3112, tp2: 9999, result_r: 1.1,
  valid_minutes: 120, tracker_fill_provenance: { provider: 'internal' }, secret: 'private' };

test('terminal quote coalesces verified pairs and declines stale, inverted and holiday quotes', async () => {
  let at = Date.UTC(2026, 11, 31, 21, 57, 30);
  let calls = 0;
  let quote = { symbol: 'XAUUSD', source: 'exness_ws', bid: 3500, ask: 3500.123, sourceAt: at, secret: 'fixture' };
  const dashboard = createDashboard({ now: () => at, getPairedQuote: async () => { calls++; return quote; },
    getQuote: () => assert.fail('Paired quote must not fall back to the legacy feed') });
  const read = () => request(dashboard, '/api/dashboard/quote?paired=1');
  const concurrent = await Promise.all(Array.from({ length: 10 }, read));
  assert.equal(calls, 1);
  for (const result of concurrent) {
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), {
      bid: 3500, ask: 3500.123, price: 3500, at, sourceAt: at, stale: false, marketState: 'open'
    });
  }
  at += 2500;
  quote = { ...quote, ask: 3499 };
  assert.equal(JSON.parse((await read()).body).marketState, 'unavailable');
  assert.equal(calls, 2);
  at += 22000;
  quote = { ...quote, ask: 3500.123 };
  assert.equal((await read()).status, 503);
  assert.equal(calls, 3);
  at = Date.UTC(2027, 0, 1, 8);
  const holiday = await read();
  assert.equal(holiday.status, 200);
  assert.deepEqual(JSON.parse(holiday.body), { marketState: 'closed', stale: true });
  assert.equal(calls, 3);
  at = Date.UTC(2027, 0, 3, 23, 3);
  assert.equal((await read()).status, 503);
  assert.equal(calls, 3);
});

function server(password, fetch) {
  let handle, calls = 0;
  const deps = {
    dotenv: { config() {} },
    fs: { ...fs, existsSync: file => !file.endsWith('.env') && fs.existsSync(file) },
    http: { createServer: fn => { handle = fn; return { listen() {} }; } },
    './lib/dashboard-ui': require('../lib/dashboard-ui'),
    './lib/analyze': {
      checkWebsiteMarket: async () => {},
      analyze: async () => ({ verdict: 'WAIT', rationale: 'Mocked market analysis' })
    },
    './lib/scanner-api': { boot() {}, handle: (_, res, route, _url, send) => {
      calls++; return send(res, 200, { action: route });
    } },
    './lib/telegram': { start() { assert.fail('Telegram started'); } },
    './lib/tracker': { updateOpen() { assert.fail('Tracker executed'); } }
  };
  vm.runInNewContext(source, {
    __dirname: root, process: { env: { BASIC_PASS: password, TELEGRAM_WORKER: '0' } }, URL, URLSearchParams, Buffer, AbortSignal, fetch,
    require: id => Object.hasOwn(deps, id) ? deps[id] : requireFromServer(id), setInterval() {}, console
  });
  return { handle, calls: () => calls };
}

async function request(handler, url, method = 'GET', headers = {}, peer = '127.0.0.1') {
  const output = {};
  const response = {
    setHeader(k, v) { (output.headers ??= {})[k] = v; },
    writeHead(status, headers) { output.status = status; Object.assign(output.headers ??= {}, headers); },
    end(body) { output.body = body?.toString(); }
  };
  await handler({ url, method, headers, socket: { remoteAddress: peer } }, response, new URL(url, 'http://localhost'));
  return output;
}

test('all dashboard pages and chart assets are public, admin routes fail closed without credentials', async () => {
  for (const password of ['', 'fixture-password']) {
    const app = server(password);
    for (const route of ['/', '/dashboard', '/signals', '/history', '/statistics', '/analysis', '/goldbot.css', '/lwc.js', '/goldbot-drawings.js']) {
      assert.equal((await request(app.handle, route)).status, 200, route);
    }
    for (const route of ['/index.html', '/scanner', '/api/scan/status', '/api/scan/start', '/api/scan/stop',
      '/api/scan/once', '/api/scanner/once', '/api/track', '/api/export', '/api/flip', '/api/free',
      '/api/dbg', '/api/blog', '/api/prompt', '/api/request-key', '/api/scalp/start', '/api/analyze',
      '/preview-ui.cjs', '/api/chat', '/api/auth', '/api/chart', '/api/stats', '/.env', '/%2e%2e/.env']) {
      assert.equal((await request(app.handle, route)).status, 401, route);
    }
    assert.equal(app.calls(), 0);
  }
});

test('scanner mutations require authenticated same-origin POST', async () => {
  const app = server('fixture-password');
  assert.equal((await request(app.handle, '/api/scan/start', 'GET', { authorization: auth })).status, 405);
  assert.equal((await request(app.handle, '/api/scan/start', 'POST', { authorization: auth, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await request(app.handle, '/api/scan/start', 'POST', { authorization: 'Basic invalid' })).status, 401);
  assert.equal(app.calls(), 0);
  assert.equal((await request(app.handle, '/api/scan/start', 'POST', { authorization: auth })).status, 200);
  assert.equal(app.calls(), 1);
});

test('dashboard public data exposes published fields only and coalesces reads', async () => {
  let storeCalls = 0, marketCalls = 0;
  const handle = createDashboard({ directory: path.join(root, 'public'), getQuote: async () => ({price: 3100, ts: now/1000, secret: 1}),
    listSince: async () => { storeCalls++; return [row, {...row, id:2, sent:false}, {...row, id:3, src:'ai'}]; },
    getCandles: async (symbol, frame, count) => {
      assert.deepEqual([symbol,frame,count],['XAUUSD','H1',200]);
      marketCalls++; return [{ t:60, o:3100, h:3103, l:3099, c:3102, private:1 }];
    } });
  const responses = await Promise.all([request(handle, '/api/dashboard/signals'), request(handle, '/api/dashboard/signals')]);
  assert.equal(storeCalls, 1);
  const payload = JSON.parse(responses[0].body);
  assert.deepEqual(payload.signals.map(x => x.id), [1]);
  assert.equal(payload.stats.win, 1);
  assert.equal(payload.stats.netR, 1.1);
  for (const key of ['tp2','tracker_fill_provenance','secret']) assert.equal(Object.hasOwn(payload.signals[0], key), false);
  assert.equal((await request(handle,'/api/dashboard/chart?tf=M1')).status, 400);
  const chart = await request(handle,'/api/dashboard/chart?tf=H1&symbol=BTCUSDT&n=9999');
  assert.equal(marketCalls,1);
  assert.deepEqual(JSON.parse(chart.body).candles,[{ time:60,open:3100,high:3103,low:3099,close:3102 }]);
  assert.deepEqual(JSON.parse((await request(handle,'/api/dashboard/quote')).body),{price:3100,at:now,sourceAt:now,stale:false});
  assert.equal((await request(handle,'/api/dashboard/signals','POST')).status,405);
  assert.equal((await request(handle,'/api/dashboard/signals?days=365')).status,400);
});

test('public provider errors are sanitized and recover on the next request', async () => {
  let count = 0, time = now;
  const handle = createDashboard({now: () => time, directory:path.join(root,'public'),listSince:async () => {
    if (++count === 1) throw Error('private backend detail');
    return [];
  }});
  const error = await request(handle,'/api/dashboard/signals');
  assert.equal(error.status,503);
  assert.doesNotMatch(error.body,/private/);
  assert.equal((await request(handle,'/api/dashboard/signals')).status,503);
  assert.equal(count,1);
  time += 2000;
  assert.equal((await request(handle,'/api/dashboard/signals')).status,200);
});

test('20 concurrent public price requests share one bridge chain across both aliases', async t => {
  let calls = 0;
  const app = server('', async url => {
    assert.match(url, /127\.0\.0\.1:5001\/price$/);
    calls++;
    throw Error('simulated bridge outage');
  });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    request(app.handle, i % 2 ? '/api/price' : '/api/dashboard/quote')));
  assert.ok(results.every(x => x.status === 503 && JSON.parse(x.body).price === null));
  assert.equal((await request(app.handle, '/api/price')).status, 503);
  assert.equal(calls, 1);
  t.diagnostic('20 concurrent + 1 backoff request: quote upstream=1');
});

test('20 concurrent chart requests share one MT5 bridge chain and avoid paid provider fallback', async t => {
  let calls = 0;
  const app = server('', async url => {
    assert.match(url, /127\.0\.0\.1:5001\/candles\?tf=M15&n=200&tracker=1$/);
    calls++;
    throw Error('simulated bridge outage');
  });
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    request(app.handle, '/api/dashboard/chart?tf=M15')));
  assert.ok(results.every(x => x.status === 503));
  assert.equal((await request(app.handle, '/api/dashboard/chart?tf=M15')).status, 503);
  assert.equal(calls, 1);
  t.diagnostic('20 concurrent + 1 backoff request: chart upstream=1');
});

test('cold quote failures preserve the old 5, 5, 10, 20 and 30 second retry cadence', async t => {
  let time = now, calls = 0, healthy = false;
  const handle = createDashboard({ now: () => time, async getQuote() {
    calls++;
    if (!healthy) throw Error('outage');
    return { price: 3100, ts: time / 1000 };
  } });
  for (const [i, delay] of [5000,5000,10000,20000,30000,30000].entries()) {
    assert.equal((await request(handle, '/api/price')).status, 503);
    time += delay - 1;
    assert.equal((await request(handle, '/api/dashboard/quote')).status, 503);
    assert.equal(calls, i + 1);
    time++;
  }
  healthy = true;
  const response = await request(handle, '/api/dashboard/quote');
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).stale, false);
  assert.equal(calls, 7);
  t.diagnostic('6 failed retry slots + recovery: upstream=7; intermediate requests=0');
});

test('last known quote and chart preserve source timestamps and report stale until recovery', async () => {
  let time = now, healthy = true, prices = 0, charts = 0;
  const candleOpen = Math.floor(time / 900000) * 900000;
  const handle = createDashboard({ now: () => time,
    async getQuote() {
      prices++;
      if (!healthy) throw Error('outage');
      return { price: 3100, ts: time / 1000 };
    },
    async getCandles() {
      charts++;
      if (!healthy) throw Error('outage');
      return [{ t: candleOpen / 1000, o: 3100, h: 3110, l: 3099, c: 3105 }];
    }
  });
  const body = async route => JSON.parse((await request(handle, route)).body);
  assert.equal((await body('/api/price')).stale, false);
  const freshChart = await body('/api/dashboard/chart');
  healthy = false;
  time += 1999;
  await body('/api/dashboard/quote');
  assert.equal(prices, 1);
  time++;
  assert.deepEqual(await body('/api/dashboard/quote'), { price: 3100, at: null, sourceAt: now, stale: true });
  await body('/api/price');
  assert.equal(prices, 2);
  time = now + 29999;
  assert.equal((await body('/api/dashboard/chart')).stale, false);
  time++;
  const staleChart = await body('/api/dashboard/chart');
  assert.deepEqual(staleChart.candles, freshChart.candles);
  assert.equal(staleChart.sourceAt, candleOpen);
  assert.equal(staleChart.cachedAt, freshChart.cachedAt);
  assert.equal(staleChart.stale, true);
  await body('/api/dashboard/chart');
  assert.equal(charts, 2);
  healthy = true;
  time += 2000;
  assert.equal((await body('/api/dashboard/chart')).stale, false);
  assert.equal((await body('/api/price')).stale, false);
  healthy = false;
  time += 86400001;
  assert.equal((await request(handle, '/api/price')).status, 503);
  assert.equal((await request(handle, '/api/dashboard/chart')).status, 503);
});

test('rate limit uses socket peer and enforces global burst across peers', async () => {
  let time = now, calls = 0;
  const handle = createDashboard({ now: () => time, async getQuote() {
    calls++;
    return { price: 3100, ts: time / 1000 };
  } });
  for (let i = 0; i < 40; i++) assert.equal((await request(handle, '/api/price', 'GET',
    { 'x-forwarded-for': '198.51.100.' + i })).status, 200);
  assert.equal((await request(handle, '/api/dashboard/quote')).status, 429);
  assert.equal(calls, 1);
  for (let i = 0; i < 160; i++) {
    assert.equal((await request(handle, '/api/price', 'GET', {}, '203.0.113.' + i)).status, 200);
  }
  assert.equal((await request(handle, '/api/price', 'GET', {}, '192.0.2.1')).status, 429);
  time += 1000;
  assert.equal((await request(handle, '/api/price')).status, 200);
});

test('upstream concurrency is capped at four distinct keys without queuing', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const handle = createDashboard({ async getCandles() {
    calls++;
    await blocked;
    return [{ t: (now - 60000) / 1000, o: 3100, h: 3110, l: 3099, c: 3105 }];
  }, getQuote: async () => assert.fail('fifth upstream request') });
  const jobs = ['M5', 'M15', 'H1', 'H4'].map(tf => request(handle, '/api/dashboard/chart?tf=' + tf));
  assert.equal((await request(handle, '/api/price')).status, 503);
  assert.equal(calls, 4);
  release();
  assert.ok((await Promise.all(jobs)).every(x => x.status === 200));
});

test('healthy public chart uses timestamped MT5 Bid data and rejects another feed identity', async () => {
  const ts = Math.floor(Date.now() / 900000) * 900000;
  let correct = true;
  const app = server('', async url => {
    assert.match(url, /127\.0\.0\.1:5001\/candles\?tf=(M15|H1)&n=200&tracker=1$/);
    return { ok: true, async json() {
      return { source_symbol: correct ? 'XAUUSD' : 'OTHER', price_basis: 'bid',
        candles: [{ t: ts, o: 3100, h: 3110, l: 3099, c: 3105 }] };
    } };
  });
  const result = await request(app.handle, '/api/dashboard/chart?tf=M15');
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.body).sourceAt, ts);
  assert.equal(JSON.parse(result.body).candles[0].time, ts / 1000);
  assert.deepEqual(JSON.parse(result.body).quality, requireFromServer('./lib/quality').assess([{
    t: ts / 1000, o: 3100, h: 3110, l: 3099, c: 3105
  }]));
  assert.equal(JSON.parse(result.body).stale, false);
  correct = false;
  assert.equal((await request(app.handle, '/api/dashboard/chart?tf=H1')).status, 503);
});

test('V2 analysis workspace renders for public viewing with protected execution routes', async () => {
  const app = server('');
  const workspace = await request(app.handle, '/analysis');
  assert.equal(workspace.status, 200);
  assert.match(workspace.body, /Market Analysis/);
  assert.match(workspace.body, /Image Analysis/);
  assert.equal((await request(app.handle, '/goldbot-analysis.js')).status, 200);
  assert.equal((await request(app.handle, '/history')).status, 200);
  for (const [url, method] of [['/api/analyze', 'POST'], ['/api/analyze', 'GET'], ['/api/free', 'GET']]) {
    assert.equal((await request(app.handle, url, method)).status, 401);
  }
});

test('Dashboard aliases run the same authenticated AI browser workflow', {
  skip: !process.env.GOLDBOT_PLAYWRIGHT || !process.env.GOLDBOT_BROWSER,
  timeout: 30000
}, async () => {
  const { chromium } = require(process.env.GOLDBOT_PLAYWRIGHT);
  const http = require('node:http');
  const path = require('node:path');
  const { createDashboard } = require('../lib/dashboard-ui');
  const dashboard = createDashboard({ directory: path.resolve(__dirname, '../public') });
  const now = Date.now();
  const app = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const reply = body => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/dashboard/chart') {
      return reply({ candles: Array.from({ length: 60 }, (_, i) => ({
        time: Math.floor(now / 900000) * 900 - (60-i)*900,
        open: 3530, high: 3534, low: 3528, close: 3532
      })) });
    }
    if (url.pathname === '/api/dashboard/quote') return reply({ price: 3532, at: now });
    if (url.pathname === '/api/dashboard/signals') return reply({ signals: [{
      id: 1, status: 'pending', entryLow: 3530, entryHigh: 3531, sl: 3524, tp1: 3540
    }] });
    if (url.pathname.startsWith('/api/')) return reply([]);
    if (!await dashboard(req, res, url)) { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.GOLDBOT_BROWSER, headless: true });
    for (const route of ['/', '/dashboard']) {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const calls = [];
      let accept = false;
      await page.route('**/*', async intercepted => {
        const req = intercepted.request();
        const url = new URL(req.url());
        if (url.origin !== origin) return intercepted.abort();
        if (!['/api/analyze', '/api/free'].includes(url.pathname)) return intercepted.continue();
        calls.push({ path: url.pathname, auth: req.headers().authorization });
        if (!accept) return intercepted.fulfill({ status: 401, json: {} });
        return intercepted.fulfill({ json: {
          requestId: req.headers()['x-analysis-request-id'],
          signal: { verdict: 'BUY', entry: { low: 3534, high: 3535 }, stop_loss: 3530, tp1: 3542 }
        } });
      });
      await page.goto(origin + route);
      await page.getByText('Signal #1 · PENDING').waitFor();
      const analyze = page.locator('#market-run');
      const free = page.locator('#free-analysis');
      const auth = page.locator('#analysis-auth[open]');
      const submit = async () => {
        await auth.locator('#analysis-user').fill('admin');
        await auth.locator('#analysis-password').fill('fixture-password');
        await auth.locator('button[type=submit]').click();
      };
      await analyze.click();
      await auth.waitFor();
      assert.equal(calls.length, 0, route);
      await submit();
      await page.getByText('Website credentials were not accepted.').waitFor();
      await free.click();
      await auth.waitFor();
      assert.equal(calls.length, 1, route);
      accept = true;
      await submit();
      await page.getByText('Analysis levels · XAUUSD').waitFor();
      assert.match(await page.locator('#market-result').innerText(), /3,542.00/);
      const restore = page.getByRole('button', { name: 'Show active scanner signal' });
      await restore.click();
      await page.getByText('Signal #1 · PENDING').waitFor();
      await analyze.click();
      await page.getByText('Analysis levels · XAUUSD').waitFor();
      await restore.click();
      await page.getByText('Signal #1 · PENDING').waitFor();
      assert.deepEqual(calls, ['/api/analyze', '/api/free', '/api/analyze']
        .map(path => ({ path, auth: 'Basic ' + Buffer.from('admin:fixture-password').toString('base64') })));
      await page.goto(origin + '/analysis');
      await page.locator('#image-analysis').waitFor();
      assert.equal(await page.locator('#market-analysis').isVisible(), false);
      assert.equal(await page.locator('#candles').isVisible(), false);
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => app.close(resolve));
  }
});

test('analysis session cookies are scoped, same-origin, revocable and fail closed', async () => {
  const app = server('fixture-password');
  const browser = { 'sec-fetch-site': 'same-origin', 'x-goldbot-analysis': '1' };
  const visit = await request(app.handle, '/api/analyze', 'GET', { ...browser, authorization: auth });
  assert.equal(visit.status, 400); // Authenticated, but no analysis receipt was supplied.
  const setCookie = visit.headers['Set-Cookie'];
  assert.match(setCookie, /^__Host-goldbot-analysis=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  const cookie = setCookie.split(';')[0];
  const loggedIn = { ...browser, cookie };
  const status = await request(app.handle, '/api/analysis-session', 'GET', loggedIn);
  assert.deepEqual(JSON.parse(status.body), { active: true });
  assert.equal((await request(app.handle, '/api/analyze', 'GET', loggedIn)).status, 400);
  assert.equal((await request(app.handle, '/api/scan/status', 'GET', loggedIn)).status, 401);
  assert.equal((await request(app.handle, '/api/dbg', 'GET', loggedIn)).status, 401);
  assert.equal((await request(app.handle, '/api/analyze', 'GET', { cookie })).status, 401);
  assert.equal((await request(app.handle, '/api/analyze', 'GET', { ...loggedIn, 'sec-fetch-site': 'same-site' })).status, 401);
  assert.equal((await request(app.handle, '/api/analysis-session', 'DELETE', { cookie })).status, 403);
  assert.equal((await request(server('').handle, '/api/analyze', 'GET', loggedIn)).status, 401);
  const out = await request(app.handle, '/api/analysis-session', 'DELETE', loggedIn);
  assert.equal(out.status, 200);
  assert.match(out.headers['Set-Cookie'], /Max-Age=0$/);
  assert.equal((await request(app.handle, '/api/analyze', 'GET', loggedIn)).status, 401);
});

test('analysis session expiry and process restart invalidate old tokens', () => {
  const { createAnalysisSessions } = require('../lib/analysis-session');
  let now = 1;
  const sessions = createAnalysisSessions({ now: () => now });
  const headers = { 'sec-fetch-site': 'same-origin', 'x-goldbot-analysis': '1' };
  const out = {};
  sessions.issue({ headers }, { setHeader: (key, value) => { out[key] = value; } });
  headers.cookie = out['Set-Cookie'].split(';')[0];
  assert.equal(sessions.active({ headers }, true), true);
  assert.equal(createAnalysisSessions().active({ headers }, true), false);
  assert.equal(sessions.active({ headers }, false), false);
  now += 8 * 60 * 60 * 1000;
  assert.equal(sessions.active({ headers }, true), false);
});

test('Chrome repeats analysis across navigation and prompts after logout', {
  skip: !process.env.GOLDBOT_PLAYWRIGHT || !process.env.GOLDBOT_BROWSER, timeout: 30000
}, async () => {
  const http = require('node:http');
  const { chromium } = require(process.env.GOLDBOT_PLAYWRIGHT);
  const app = server('fixture-password', async () => { assert.fail('External fetch during authentication test'); });
  const local = http.createServer(app.handle);
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.GOLDBOT_BROWSER, headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const origin = 'http://127.0.0.1:' + local.address().port;
    await page.route('**/api/dashboard/*', route => route.fulfill({ json: {} }));
    await page.goto(origin + '/');
    await page.locator('#market-run').click();
    await page.locator('#analysis-user').fill('admin');
    await page.locator('#analysis-password').fill('fixture-password');
    const first = page.waitForResponse(r => r.url().endsWith('/api/analyze'));
    await page.locator('#analysis-auth button[type=submit]').click();
    assert.equal((await first).status(), 200);
    await page.waitForFunction(() => document.getElementById('market-message').dataset.state === 'success');
    assert.equal(await page.evaluate(() => document.cookie.includes('goldbot-analysis')), false);
    const cookie = (await page.context().cookies()).find(c => c.name === '__Host-goldbot-analysis');
    assert.ok(cookie?.httpOnly && cookie?.secure);
    assert.equal(cookie.sameSite, 'Strict');
    await page.goto(origin + '/dashboard');
    const repeat = page.waitForResponse(r => r.url().endsWith('/api/analyze'));
    await page.locator('#market-run').click();
    const repeated = await repeat;
    assert.equal(repeated.status(), 200);
    assert.equal((await repeated.request().allHeaders()).authorization, undefined);
    await page.waitForFunction(() => document.getElementById('market-message').dataset.state === 'success');
    await page.locator('#analysis-sign-out').click();
    await page.waitForFunction(() => document.getElementById('analysis-session-message').textContent === 'Signed out of analysis.');
    await page.locator('#market-run').click();
    await page.locator('#analysis-auth[open]').waitFor();
  } finally {
    await browser?.close();
    await new Promise(resolve => local.close(resolve));
  }
});
