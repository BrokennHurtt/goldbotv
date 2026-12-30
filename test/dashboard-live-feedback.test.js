'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { createDashboard } = require('../lib/dashboard-ui');

const browserTest = { skip: !process.env.GOLDBOT_PLAYWRIGHT || !process.env.GOLDBOT_BROWSER, timeout: 45000 };
const seed = Date.UTC(2026, 11, 30, 15, 14, 39);
const bucket = (at, span) => Math.floor(at / 1000 / span) * span;
const staleQuote = { price: 3600, at: seed, stale: true };
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64');
const publicDir = path.resolve(__dirname, '../public');

async function withBrowser(check, market = {}) {
  const { chromium } = require(process.env.GOLDBOT_PLAYWRIGHT);
  const dashboard = createDashboard({ directory: publicDir, ...market });
  const chartObserver = `
  (() => {
    const api = window.LightweightCharts;
    window.LightweightCharts = { ...api, createChart(...args) {
      const chart = api.createChart(...args);
      const add = chart.addCandlestickSeries.bind(chart);
      chart.addCandlestickSeries = (...options) => {
        const series = add(...options);
        const lines = new Set();
        const create = series.createPriceLine.bind(series);
        const remove = series.removePriceLine.bind(series);
        series.createPriceLine = (...args) => {
          const line = create(...args);
          lines.add(line);
          return line;
        };
        series.removePriceLine = line => { lines.delete(line); remove(line); };
        window.inspectChart = () => ({
          bars: series.data(), range: chart.timeScale().getVisibleLogicalRange(),
          lines: [...lines].map(line => line.options()), lastValue: series.options().lastValueVisible
        });
        return series;
      };
      return chart;
    } };
  })();`;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/lwc.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(fs.readFileSync(path.join(publicDir, 'lwc.js'), 'utf8') + '\n' + chartObserver);
    } else if (!await dashboard(req, res, url)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.GOLDBOT_BROWSER, headless: true });
    await check(browser, origin);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

async function fixture(browser, origin, mobile = false) {
  const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 960 },
    isMobile: mobile, hasTouch: mobile });
  page.setDefaultTimeout(6000);
  await page.clock.install({ time: seed });
  const state = {
    quote: { price: 3532, at: seed, stale: false }, chartAt: seed, requests: [],
    ai: async route => route.fulfill({ status: 401, json: {} })
  };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const reply = json => route.fulfill({ json });
    if (url.pathname === '/api/dashboard/quote') return reply(state.quote);
    if (url.pathname === '/api/dashboard/chart') {
      const span = { M5: 300, M15: 900, H1: 3600, H4: 14400 }[url.searchParams.get('tf')];
      return reply({ cachedAt: state.chartAt, candles: Array.from({ length: 60 }, (_, i) => ({
        time: bucket(state.chartAt, span) - (59 - i) * span, open: 3530, high: 3534, low: 3528, close: 3531
      })) });
    }
    if (url.pathname === '/api/dashboard/signals') return reply({ signals: [{
      id: 1, status: 'pending', entryLow: 3530, entryHigh: 3531, sl: 3524, tp1: 3540
    }] });
    if (['/api/analyze', '/api/free'].includes(url.pathname)) {
      state.requests.push({ type: url.pathname, method: req.method(), id: req.headers()['x-analysis-request-id'] });
      return state.ai(route);
    }
    if (url.pathname.startsWith('/api/')) return reply([]);
    return route.continue();
  });
  return { page, state };
}

test('Live Bid updates the displayed price and forming candle without changing closed candles', browserTest, async () => {
  await withBrowser(async (browser, origin) => {
    for (const alias of ['/', '/dashboard']) {
      const { page, state } = await fixture(browser, origin);
      const chart = () => page.evaluate(() => window.inspectChart());
      const waitBid = price => page.waitForFunction(price => window.inspectChart?.().lines.some(
        line => line.lineVisible === false && line.price === price), price);
      await page.goto(origin + alias);
      await waitBid(3532);
      await page.getByText('Signal #1 · PENDING').waitFor();
      const original = await chart();
      assert.equal(original.lastValue, false);
      assert.equal(original.bars.at(-1).close, 3532);
      await page.locator('[data-tool=horizontal]').click();
      await page.locator('#candles canvas').nth(1).click();
      await page.locator('.drawing-svg line').first().waitFor({ state: 'attached' });
      const drawings = await page.evaluate(() => localStorage.getItem('goldbot-drawings-XAUUSD-v1'));
      state.quote = { price: 3536, at: seed + 4000, stale: false };
      await page.clock.fastForward(5000);
      await waitBid(3536);
      const updated = await chart();
      assert.deepEqual(updated.bars.slice(0, -1), original.bars.slice(0, -1));
      assert.deepEqual(updated.bars.at(-1), { ...original.bars.at(-1), close: 3536, high: 3536 });
      assert.deepEqual(updated.range, original.range);
      assert.ok(updated.lines.some(line => line.title === 'TP1'));
      if (alias === '/' && process.env.GOLDBOT_SCREENSHOTS) {
        await page.locator('.market-panel').screenshot({
          path: path.join(process.env.GOLDBOT_SCREENSHOTS, 'goldbot-v3-live-bid.png')
        });
      }
      assert.equal(await page.evaluate(() => localStorage.getItem('goldbot-drawings-XAUUSD-v1')), drawings);

      state.quote = staleQuote;
      await page.clock.fastForward(5000);
      await page.waitForFunction(() => window.inspectChart().lastValue);
      assert.deepEqual((await chart()).bars, updated.bars);
      state.quote = { price: 3537, at: seed + 23000, stale: false };
      await page.clock.fastForward(14000);
      await waitBid(3537);
      assert.deepEqual((await chart()).bars, updated.bars, 'rollover cannot invent a candle or amend the closed candle');

      state.chartAt = seed + 24000;
      await page.locator('[data-tf=M5]').click();
      await page.getByText(/M5 candlesticks/).waitFor();
      assert.equal((await chart()).bars.at(-1).time, bucket(state.chartAt, 300));
      assert.equal((await chart()).bars.at(-1).close, 3531, 'a tick older than a new snapshot cannot replace its close');
      assert.equal(await page.evaluate(() => localStorage.getItem('goldbot-drawings-XAUUSD-v1')), drawings);
      await page.close();
    }
  });
});

test('AI feedback waits for authentication and handles slow, rejected, failed and timed-out responses', browserTest, async () => {
  await withBrowser(async (browser, origin) => {
    for (const [alias, mobile] of [['/', false], ['/dashboard', true], ['/analysis', true]]) {
      const { page, state } = await fixture(browser, origin, mobile);
      const isImage = alias === '/analysis';
      const button = page.locator(isImage ? '#image-run' : '#market-run');
      const progress = page.locator('.analysis-progress');
      const auth = page.locator('#analysis-auth[open]');
      const result = page.locator(isImage ? '#image-result' : '#market-result');
      const submit = async () => {
        await auth.locator('#analysis-user').fill('fixture-user');
        await auth.locator('#analysis-password').fill('fixture-pass');
        await auth.locator('button[type=submit]').click();
      };
      const mockSuccess = route => route.fulfill({ json: {
        requestId: route.request().headers()['x-analysis-request-id'],
        signal: { verdict: 'BUY', entry: { low: 3534, high: 3535 }, stop_loss: 3530, tp1: 3542 }
      } });
      await page.goto(origin + alias);
      if (isImage) await page.locator('#chart-image').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: image });
      await button.click();
      await auth.waitFor();
      assert.equal(await progress.count(), 0);
      assert.equal(state.requests.length, 0);
      await submit();
      await page.getByText('Website credentials were not accepted.').waitFor();
      assert.equal(await progress.count(), 0);
      assert.equal(await button.isEnabled(), true);

      state.ai = mockSuccess;
      await button.click();
      await submit();
      await result.getByText('TP1').waitFor();
      await page.getByText('Analysis complete.').waitFor();

      let release;
      const gate = new Promise(resolve => { release = resolve; });
      state.ai = async route => { await gate; await mockSuccess(route); };
      const slowButton = mobile && !isImage ? page.locator('#free-analysis') : button;
      await slowButton.click();
      await progress.waitFor();
      assert.equal(await result.getByText('Historical', { exact: true }).isVisible(), true);
      assert.match(await slowButton.innerText(), /Analyzing\.\.\./);
      await page.clock.fastForward(2000);
      assert.match(await progress.innerText(), /2s/);
      assert.equal(await button.isDisabled(), true);
      await page.evaluate(() => {
        document.querySelector('#market-run').click();
        document.querySelector('#free-analysis').click();
        document.querySelector('#image-run').click();
      });
      assert.equal(state.requests.length, 3);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      if (process.env.GOLDBOT_SCREENSHOTS) {
        await progress.scrollIntoViewIfNeeded();
        const name = isImage ? 'image-mobile' : mobile ? 'free-mobile' : 'analyze-desktop';
        await page.screenshot({ path: path.join(process.env.GOLDBOT_SCREENSHOTS, 'goldbot-v3-' + name + '.png') });
      }
      release();
      await progress.waitFor({ state: 'detached' });
      assert.equal(await result.getByText('Historical', { exact: true }).count(), 0);

      state.ai = route => route.abort('failed');
      await button.click();
      await page.getByText(/Connection lost/).waitFor();
      await progress.waitFor({ state: 'detached' });
      assert.equal(await button.isEnabled(), true);
      assert.equal(await result.getByText('Historical', { exact: true }).count(), 1);

      let finishTimeout;
      const timeoutGate = new Promise(resolve => { finishTimeout = resolve; });
      state.ai = async route => { await timeoutGate; await route.abort().catch(() => {}); };
      await button.click();
      await progress.waitFor();
      await page.clock.fastForward(120001);
      await page.getByText(/Analysis timed out/).waitFor();
      assert.equal(await button.isEnabled(), true);
      assert.equal(await progress.count(), 0);
      finishTimeout();
      assert.equal(state.requests.length, 5);
      if (!isImage) {
        assert.equal(state.requests.at(-1).method, 'GET');
        assert.equal(state.requests.at(-1).id, state.requests.at(-2).id);
      }
      await page.close();
    }
  });
});

test('Two-second browser quote polling shares the quote cache and skips in-flight polls', browserTest, async t => {
  let now = seed;
  let bridgeCalls = 0;
  let candleCalls = 0;
  const candleOpen = bucket(seed, 900);
  const isQuote = url => new URL(url).pathname === '/api/dashboard/quote';
  await withBrowser(async (browser, origin) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.clock.install({ time: seed - 100 });
    await page.clock.pauseAt(seed);
    let browserCalls = 0;
    let responses = 0;
    let hold;
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (new URL(url).origin !== origin) return route.abort();
      if (isQuote(url)) {
        browserCalls++;
        if (hold) await hold;
      }
      return route.continue();
    });
    page.on('response', response => { if (isQuote(response.url())) responses++; });
    const nextQuote = () => page.waitForResponse(response => isQuote(response.url()) && response.ok());
    const initial = nextQuote();
    await page.goto(origin + '/dashboard');
    await initial;
    assert.equal(browserCalls, 1);
    for (let i = 1; i <= 30; i++) {
      const next = nextQuote();
      now += 2000;
      await page.clock.fastForward(2000);
      await next;
      assert.equal(browserCalls, i + 1);
    }
    assert.equal(responses, 31);
    assert.equal(bridgeCalls, 31);
    assert.equal(candleCalls, 3, 'candles still load at 0, 30 and 60 seconds');
    t.diagnostic('0–60s inclusive: browser quotes=31, shared bridge reads=31, candle loads=3');

    let release;
    hold = new Promise(resolve => { release = resolve; });
    const pending = nextQuote();
    for (let i = 0; i < 3; i++) {
      now += 2000;
      await page.clock.fastForward(2000);
    }
    assert.equal(browserCalls, 32, 'a slow request blocks subsequent poll ticks');
    assert.equal(responses, 31);
    release();
    await pending;
    hold = null;
    const resumed = nextQuote();
    now += 2000;
    await page.clock.fastForward(2000);
    await resumed;
    assert.equal(browserCalls, 33);
    await page.close();
  }, {
    now: () => now,
    getQuote: async () => {
      bridgeCalls++;
      return { price: 3530 + bridgeCalls, ts: now / 1000 };
    },
    getCandles: async () => {
      candleCalls++;
      return [{ t: candleOpen, o: 3530, h: 3534, l: 3528, c: 3531 }];
    },
    listSince: async () => [],
    getNews: async () => ({})
  });
});
