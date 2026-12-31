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
        window.inspectPointer = (x, y) => ({
          mode: chart.options().crosshair.mode,
          width: chart.timeScale().width(),
          height: chart.paneSize().height,
          price: series.coordinateToPrice(y),
          logical: (x - chart.timeScale().logicalToCoordinate(0)) /
            (chart.timeScale().logicalToCoordinate(1) - chart.timeScale().logicalToCoordinate(0))
        });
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
          bars: series.data(), markers: series.markers(), range: chart.timeScale().getVisibleLogicalRange(),
          lines: [...lines].map(line => line.options()), lastValue: series.options().lastValueVisible,
          nativeLine: series.options().priceLineVisible, colors: series.options(),
          candleY: series.priceToCoordinate(series.data().at(-1)?.close),
          bidY: series.priceToCoordinate([...lines].find(line => line.options().lineStyle === api.LineStyle.Dotted)?.options().price)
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
    if (url.pathname === '/api/dashboard/signals' && state.useStoredSignals) return route.continue();
    if (url.pathname === '/api/dashboard/signals') return reply({
      signals: state.signals ?? [{ id: 1, status: 'pending', entryLow: 3530, entryHigh: 3531, sl: 3524, tp1: 3540 }],
      stats: { win: 1, loss: 1, scored: 2, netR: 0.2 }
    });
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
        line => line.lineStyle === 1 && line.lineVisible && line.axisLabelVisible && line.price === price), price);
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
    const renderedQuote = price => page.waitForFunction(text =>
      document.querySelector('#quote')?.textContent === text,
    price.toLocaleString('en-US', { minimumFractionDigits: 2 }));
    const initial = nextQuote();
    await page.goto(origin + '/dashboard');
    await initial;
    await renderedQuote(3531);
    assert.equal(browserCalls, 1);
    for (let i = 1; i <= 30; i++) {
      const next = nextQuote();
      const chartRefresh = i % 15 === 0 ? page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/dashboard/chart' && response.ok()) : null;
      now += 2000;
      await page.clock.fastForward(2000);
      await next;
      await renderedQuote(3531 + i);
      await chartRefresh;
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
    await renderedQuote(3562);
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

test('The dotted Bid line and axis share candle direction and the SELL theme stays red', browserTest, async () => {
  await withBrowser(async (browser, origin) => {
    const red = '#f05252';
    const redRgb = 'rgb(240, 82, 82)';
    for (const [alias, mobile] of [['/', false], ['/dashboard', true]]) {
      const { page, state } = await fixture(browser, origin, mobile);
      const plot = () => page.evaluate(() => window.inspectChart());
      const bid = chart => chart.lines.filter(line => line.lineStyle === 1);
      const waitPrice = price => page.waitForFunction(price => window.inspectChart?.().lines.some(
        line => line.lineStyle === 1 && line.price === price), price);
      const assertLine = async (price, color, forms) => {
        await waitPrice(price);
        const chart = await plot();
        assert.equal(bid(chart).length, 1);
        const [line] = bid(chart);
        assert.deepEqual([line.lineVisible, line.axisLabelVisible, line.lineStyle, line.color, line.axisLabelColor],
          [true, true, 1, color, color]);
        assert.equal(chart.lastValue, false);
        assert.equal(chart.nativeLine, false);
        if (forms) {
          assert.equal(chart.bars.at(-1).close, price);
          assert.equal(chart.bidY, chart.candleY);
        }
        assert.ok(Number.isFinite(chart.bidY));
        return chart;
      };
      state.signals = [
        { id: 2, side: 'SELL', status: 'pending', entryLow: 3532, entryHigh: 3533, sl: 3536, tp1: 3524 },
        { id: 3, side: 'SELL', status: 'loss', entryLow: 3532, entryHigh: 3533, sl: 3536, tp1: 3524 },
        { id: 4, side: 'BUY', status: 'win', entryLow: 3530, entryHigh: 3531, sl: 3524, tp1: 3540 }
      ];
      await page.goto(origin + alias);
      await page.getByText('Signal #2 · PENDING').waitFor();
      const original = await assertLine(3532, '#39dc95', true);
      const sl = () => plot().then(chart => chart.lines.find(line => line.title === 'SL'));
      assert.deepEqual([original.colors.downColor, original.colors.borderDownColor, original.colors.wickDownColor],
        [red, red, red]);
      assert.equal((await sl()).color, red);
      assert.equal(original.lines.find(line => line.title === 'Entry low').axisLabelVisible, false,
        'a signal level at the Bid does not produce a second line or axis label');
      assert.equal(bid(original)[0].title, 'Bid · Entry low');

      for (const [price, title, color] of [[3536,'SL','#39dc95'],[3524,'TP1',red]]) {
        const at = await page.evaluate(() => Date.now());
        state.quote = { price, at, stale:false };
        await page.clock.fastForward(2000);
        const overlap = await assertLine(price,color,true);
        assert.equal(bid(overlap)[0].title, 'Bid · ' + title);
        assert.equal(overlap.lines.find(line => line.title === title).axisLabelVisible,false);
      }
      const quoteAt = await page.evaluate(() => Date.now());
      state.quote = { price: 3529, at: quoteAt, stale: false };
      await page.clock.fastForward(2000);
      await assertLine(3529, red, true);
      for (const title of ['Entry low','SL','TP1']) {
        assert.equal((await plot()).lines.find(line => line.title === title).axisLabelVisible,true);
      }
      assert.equal(bid(await plot())[0].title,'');
      await page.locator('#zoom-in').click();
      await assertLine(3529, red, true);
      await page.locator('#fullscreen').click();
      await page.getByRole('button', { name: 'Exit fullscreen' }).waitFor();
      await assertLine(3529, red, true);
      await page.getByRole('button', { name: 'Exit fullscreen' }).click();

      if (process.env.GOLDBOT_SCREENSHOTS) {
        await page.locator('#chart-reset').click();
        const name = mobile ? 'mobile' : 'desktop';
        await page.locator('.market-panel').screenshot({ path: path.join(process.env.GOLDBOT_SCREENSHOTS,
          'goldbot-v32-live-bid-' + name + '.png') });
      }
      const beforeRollover = await plot();
      state.quote = { price: 3533, at: seed + 22000, stale: false };
      await page.clock.fastForward(19000);
      const rollover = await assertLine(3533, red, false);
      assert.deepEqual(rollover.bars, beforeRollover.bars);
      state.chartAt = seed + 29000;
      await page.clock.fastForward(6000);
      await page.waitForFunction(time => window.inspectChart().bars.at(-1).time === time, bucket(state.chartAt, 900));
      const refreshed = await assertLine(3533, '#39dc95', false);
      assert.equal(refreshed.bars.at(-1).close, 3531, 'server snapshot takes precedence over an older quote');

      state.quote = { price: 3529, at: seed + 31000, stale: false };
      await page.locator('[data-tf=M5]').click();
      await page.getByText(/M5 candlesticks/).waitFor();
      await page.clock.fastForward(2000);
      await assertLine(3529, red, true);
      state.quote = staleQuote;
      await page.clock.fastForward(2000);
      await page.waitForFunction(() => window.inspectChart().lastValue);
      const stale = await plot();
      assert.equal(bid(stale).length, 0);
      assert.equal(stale.nativeLine, true);

      const colorOf = selector => page.locator(selector).first().evaluate(node => getComputedStyle(node).color);
      await page.goto(origin + '/signals?tab=history');
      await page.locator('.status.loss').waitFor();
      assert.equal(await colorOf('.direction.sell'), redRgb);
      assert.equal(await colorOf('.status.loss'), redRgb);
      assert.equal(await colorOf('.signal-card[data-side=sell] .stop dd'), redRgb);
      assert.equal(await page.locator('.signal-card[data-side=sell]').evaluate(node =>
        getComputedStyle(node).borderTopColor), 'rgba(240, 82, 82, 0.333)');
      assert.equal(await colorOf('.status.win'), 'rgb(57, 220, 149)');
      if (process.env.GOLDBOT_SCREENSHOTS && mobile) {
        await page.screenshot({ path: path.join(process.env.GOLDBOT_SCREENSHOTS, 'goldbot-v32-sell-mobile.png') });
      }
      await page.goto(origin + '/statistics');
      await page.locator('[data-outcome=loss]').waitFor();
      assert.equal(await colorOf('[data-outcome=loss]'), redRgb);
      assert.equal(await page.locator('[data-outcome=loss] progress').evaluate(node =>
        getComputedStyle(node).accentColor), redRgb);
      assert.equal(await colorOf('#stats-metrics .metric:nth-child(3) strong'), redRgb);

      state.ai = route => route.fulfill({ json: { requestId: route.request().headers()['x-analysis-request-id'],
        signal: { verdict: 'SELL', entry: { low: 3532, high: 3533 }, stop_loss: 3536, tp1: 3524 } } });
      await page.goto(origin + alias);
      await page.locator('#market-run').click();
      await page.locator('#analysis-user').fill('fixture-user');
      await page.locator('#analysis-password').fill('fixture-pass');
      await page.locator('#analysis-auth-form button[type=submit]').click();
      await page.locator('#market-result .direction.sell').waitFor();
      assert.equal(await colorOf('#market-result .direction.sell'), redRgb);
      assert.equal(await colorOf('#market-result .stop dd'), redRgb);
      await page.close();
    }
  });
});

test('Crosshair tracks exact pointer coordinates over bars, whitespace and drawing hit targets', browserTest, async () => {
  await withBrowser(async (browser, origin) => {
    const { page, state } = await fixture(browser, origin);
    await page.goto(origin);
    await page.locator('#chart-message').waitFor({ state: 'hidden' });
    const plot = page.locator('#candles');
    const root = page.locator('.plot-crosshair');
    const box = await plot.boundingBox();
    const pane = await page.evaluate(() => window.inspectPointer(0, 0));
    assert.equal(pane.mode, 0, 'Lightweight Charts Normal mode');
    const x = Math.floor(pane.width - 12), y = Math.floor(pane.height * .4);
    const read = () => root.evaluate(node => ({
      x: parseFloat(node.querySelector('.plot-crosshair-vertical').style.left),
      y: parseFloat(node.querySelector('.plot-crosshair-horizontal').style.top),
      price: node.querySelector('.plot-crosshair-price').textContent,
      time: node.querySelector('.plot-crosshair-time').textContent
    }));
    const move = async (x, y) => {
      await page.mouse.move(box.x + x, box.y + y);
      await root.waitFor();
      await page.waitForFunction(({ x, y }) =>
        Math.abs(parseFloat(document.querySelector('.plot-crosshair-vertical').style.left) - x) < 1 &&
        Math.abs(parseFloat(document.querySelector('.plot-crosshair-horizontal').style.top) - y) < 1,
      { x, y });
      const cross = await read();
      const point = await page.evaluate(({ x, y }) => window.inspectPointer(x, y), cross);
      assert.equal(cross.price, point.price.toFixed(2));
      return cross;
    };
    assert.ok((await page.evaluate(({ x, y }) => window.inspectPointer(x, y), { x, y })).logical > 59);
    const empty = await move(x, y);
    const fine = await move(x + 2, y + 4);
    assert.notEqual(fine.time, empty.time, 'nearby sub-bar coordinates display different times');
    assert.notEqual(fine.price, empty.price, 'vertical movement changes the displayed price');

    await page.locator('[data-tool=horizontal]').click();
    const dx = Math.floor(pane.width * .4);
    await page.mouse.click(box.x + dx, box.y + y);
    const hit = page.locator('.drawing-hit').first();
    await hit.waitFor({ state: 'attached' });
    const hitY = Math.round(Number(await hit.getAttribute('y1')));
    await move(dx, hitY);
    assert.ok(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('drawing-hit'),
      { x: box.x + dx, y: box.y + hitY }));
    await page.mouse.down();
    await move(dx, hitY + 10);
    await page.mouse.up();
    assert.equal(await plot.evaluate(() => JSON.parse(localStorage.getItem('goldbot-drawings-XAUUSD-v1')).length), 1);

    const before = await move(x, y);
    state.quote = { price: 3527, at: seed + 1000, stale: false };
    await page.clock.fastForward(2000);
    await page.waitForFunction(() => window.inspectChart().bars.at(-1).close === 3527);
    await page.waitForFunction(({ x, y }) => {
      const node = document.querySelector('.plot-crosshair-price');
      return node.textContent === window.inspectPointer(x,y).price.toFixed(2);
    }, before);
    const after = await read();
    assert.deepEqual([after.x,after.y,after.time], [before.x,before.y,before.time]);
    if (process.env.GOLDBOT_SCREENSHOTS) {
      await page.locator('.market-panel').screenshot({ path: path.join(process.env.GOLDBOT_SCREENSHOTS,
        'goldbot-v32-crosshair-desktop.png') });
    }
    await page.close();
  });
});

test('Mobile chart supports long-press crosshair, pan and pinch without creating drawings', browserTest, async () => {
  await withBrowser(async (browser, origin) => {
    const { page } = await fixture(browser, origin, true);
    await page.goto(origin + '/dashboard');
    await page.locator('#chart-message').waitFor({ state: 'hidden' });
    const box = await page.locator('#candles').boundingBox();
    const pane = await page.evaluate(() => window.inspectPointer(0, 0));
    const root = page.locator('.plot-crosshair');
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touches) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: touches.map(([x,y],id) => ({ x:box.x+x, y:box.y+y, id }))
    });
    const x = Math.floor(pane.width * .45), y = Math.floor(pane.height * .4);
    await touch('touchStart', [[x,y]]);
    await page.clock.fastForward(340);
    await root.waitFor();
    const lineX = () => root.locator('.plot-crosshair-vertical').evaluate(node => parseFloat(node.style.left));
    assert.ok(Math.abs((await lineX())-x) <= 1);
    await touch('touchMove', [[x + 16,y]]);
    await page.waitForFunction(target => Math.abs(parseFloat(
      document.querySelector('.plot-crosshair-vertical').style.left)-target) <= 1, x+16);
    if (process.env.GOLDBOT_SCREENSHOTS) {
      await page.locator('.market-panel').screenshot({ path: path.join(process.env.GOLDBOT_SCREENSHOTS,
        'goldbot-v32-crosshair-mobile.png') });
    }
    await touch('touchEnd', []);
    await root.waitFor({ state: 'hidden' });

    const getRange = () => page.evaluate(() => window.inspectChart().range);
    const priorPan = await getRange();
    await touch('touchStart', [[x,y]]);
    for (const offset of [16,32,48,64]) await touch('touchMove', [[x+offset,y]]);
    await touch('touchEnd', []);
    await page.waitForFunction(range => Math.abs(window.inspectChart().range.from-range.from) > .1, priorPan);
    const priorPinch = await getRange();
    await touch('touchStart', [[x-18,y],[x+18,y]]);
    for (const offset of [30,45,60]) await touch('touchMove', [[x-offset,y],[x+offset,y]]);
    await touch('touchEnd', []);
    await page.waitForFunction(range => {
      const next = window.inspectChart().range;
      return Math.abs((next.to-next.from)-(range.to-range.from)) > .1;
    }, priorPinch);
    assert.equal(await root.isVisible(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('goldbot-drawings-XAUUSD-v1')), null);
    await page.close();
  });
});

test('The four stored strategies retain history labels, per-strategy scores and Original C chart evidence', browserTest, async () => {
  const mssAt = bucket(seed,900)*1000;
  const levels = [['bull FVG','FVG-06'],['MSS research','MSS + FVG'],
    ['OB-CHoCH-MSS','OB-CHoCH-MSS'],['BPR research','BPR']];
  const rows = levels.map(([name], i) => ({
    id: 10+i, at: mssAt, valid_minutes:120, src:'scan', sent:true, symbol:'XAUUSD', tf:'M15',
    status:i===2?'loss':'win', verdict:i===2?'SELL':'BUY', entry_low:3532.013, entry_high:3532.013,
    sl:i===2?3537.013:3527.013,tp1:i===2?3526.013:3538.013,
    result_r:i===2?-1:1.2, level_name:(i===2?'OB-CHoCH-MSS':'GOLDBOT V3')+' | '+name,
    ...(i===2?{ signal_evidence:{ setup_evidence:{
      kind:'OB-CHoCH-MSS',low:3532.013,high:3536.913,
      structure:{choch_at:mssAt-4*900000,choch_level:3531.2,mss_at:mssAt,mss_level:3529.2},
      private_fixture:'must not be published'
    } } }:{})
  }));
  await withBrowser(async(browser,origin)=>{
    for(const mobile of [false,true]){
      const {page,state}=await fixture(browser,origin,mobile);
      state.useStoredSignals=true;
      await page.goto(origin+'/history');
      for(const [i,[,name]] of levels.entries()){
        const card=page.locator('.signal-card').filter({hasText:'#'+String(10+i)});
        await card.getByText(name,{exact:true}).waitFor();
        assert.match(await card.innerText(),/TP1/);
        assert.doesNotMatch(await card.innerText(),/TP2|private_fixture/);
      }
      const obCard=page.locator('.signal-card').filter({hasText:'#12'});
      assert.match(await obCard.innerText(),/3,532\.013/);
      assert.match(await obCard.innerText(),/3,537\.013/);
      assert.match(await obCard.innerText(),/3,526\.013/);
      assert.match(await obCard.innerText(),/1:1\.20/);
      assert.match(await obCard.innerText(),/Expiry/);
      await obCard.getByRole('link',{name:/View on chart/}).click();
      await page.getByText(/Signal #12 · LOSS · OB/).waitFor();
      const plot=await page.evaluate(()=>window.inspectChart());
      assert.deepEqual(plot.markers.map(marker=>marker.text),['CHoCH 3,531.20','MSS 3,529.20']);
      assert.equal(plot.lines.find(line=>line.title==='Entry / OB low').price,rows[2].signal_evidence.setup_evidence.low);
      assert.equal(plot.lines.find(line=>line.title==='OB high').price,rows[2].signal_evidence.setup_evidence.high);
      for(const [title,price] of [['Entry / OB low',rows[2].entry_low],['SL',rows[2].sl],['TP1',rows[2].tp1]]){
        assert.equal(plot.lines.find(line=>line.title===title).price,price);
      }
      await page.goto(origin+'/statistics');
      for(const [,name] of levels)await page.locator('#strategy-outcomes').getByText(name+' ·',{exact:false}).waitFor();
      assert.match(await page.locator('#strategy-outcomes').innerText(),/OB-CHoCH-MSS · 0 W \/ 1 L/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const response=await page.request.get(origin+'/api/dashboard/signals');
      assert.ok(response.ok());
      assert.doesNotMatch(await response.text(),/private_fixture|signal_evidence/);
      await page.close();
    }
  },{now:()=>seed,listSince:async()=>rows});
});
