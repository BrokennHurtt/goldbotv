'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const route = location.pathname;
  const page = ({
    '/signals': ['Signals', 'TRADING SIGNALS'],
    '/history': ['History', 'CLOSED SIGNALS'],
    '/statistics': ['Statistics', 'SCANNER PERFORMANCE'],
    '/analysis': ['Image AI', 'IMAGE ANALYSIS']
  })[route] || ['Dashboard', 'MARKET OVERVIEW'];
  const isDashboard = route === '/' || route === '/dashboard';
  const isList = route === '/signals' || route === '/history';
  const isStats = route === '/statistics';
  const isAnalysis = route === '/analysis';
  const params = new URLSearchParams(location.search);
  const symbol = isDashboard && params.get('symbol') === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
  const btc = symbol === 'BTCUSDT';
  const symbolQuery = btc ? '&symbol=BTCUSDT' : '';
  if (isDashboard) {
    const selector = $('market-symbol');
    selector.value = symbol;
    selector.addEventListener('change', () => {
      const next = new URL(location.href);
      next.searchParams.delete('signal');
      if (selector.value === 'BTCUSDT') next.searchParams.set('symbol', 'BTCUSDT');
      else next.searchParams.delete('symbol');
      location.assign(next.href);
    });
    if (btc) {
      $('chart-title').textContent = symbol;
      document.querySelector('.brand small').textContent = 'BTCUSDT MARKET DESK';
      $('instrument-description').textContent = 'Bitcoin Spot / USDT';
      $('candles').setAttribute('aria-label', 'BTCUSDT candlestick chart');
      document.querySelector('.rail-end').textContent = 'BTCUSDT · Spot Bitcoin';
      document.querySelector('.footer span:last-child').textContent = 'BTCUSDT · UTC timestamps';
    }
  }
  const isHistory = route === '/history' || params.get('tab') === 'history';
  const formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const timestampFormatter = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const format = value => Number.isFinite(value) ? formatter.format(value) : '—';
  const stamp = value => Number.isFinite(value)
    ? timestampFormatter.format(value) + ' UTC' : '—';
  const setText = (id, value) => {
    const el = $(id);
    if (el.textContent !== value) el.textContent = value;
  };
  const element = (tag, text, cls) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = text;
    return item;
  };
  async function request(url, signal) {
    const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Data unavailable');
    return response.json();
  }
  function feed(state, label) {
    $('feed').dataset.state = state;
    const text = $('feed').lastElementChild;
    if (text.textContent !== label) text.textContent = label;
  }

  $('page-title').textContent = page[0];
  $('page-kicker').textContent = page[1];
  document.title = 'GOLDBOT · ' + page[0];
  document.querySelector('.nav a[href="' + (isDashboard ? '/' : isList ? '/signals' : route) + '"]')?.setAttribute('aria-current', 'page');
  $('dashboard-view').hidden = !isDashboard;
  $('list-view').hidden = !isList;
  $('statistics-view').hidden = !isStats;
  $('feed').hidden = isStats;
  $('analysis-view').hidden = !isAnalysis;
  if (isDashboard) {
    $('dashboard-ai').append($('market-analysis'));
    $('main').append($('analysis-auth'));
  }
  if (isList) {
    (isHistory ? $('history-tab') : $('active-tab')).setAttribute('aria-current', 'page');
    if (['7', '30', '90'].includes(params.get('days'))) $('days').value = params.get('days');
    const syncFilter = () => {
      const days = $('days').value;
      $('active-tab').href = '/signals?days=' + days;
      $('history-tab').href = '/signals?tab=history&days=' + days;
      const next = new URL(location.href);
      next.searchParams.set('days', days);
      history.replaceState(null, '', next);
    };
    syncFilter();
    $('days').addEventListener('change', syncFilter);
  }

  let quotePending = false;
  let marketState = 'unavailable';
  let lastHistorical;

  function pairedReadout(q) {
    const paired = q?.marketState === 'open' && freshBid(q) &&
      Number.isFinite(q.bid) && q.bid === q.price && Number.isFinite(q.ask) && q.ask >= q.bid;
    setText('pair-bid', paired ? format(q.bid) : '—');
    setText('pair-ask', paired ? format(q.ask) : '—');
    setText('pair-spread', paired ? (q.ask - q.bid).toFixed(3) : '—');
  }

  function marketReadout() {
    if (!isDashboard) return;
    const live = freshBid(liveBid) && marketState === 'open';
    const state = marketState === 'closed' ? 'Market Closed' : live ? 'Market Open' : 'Quote Unavailable';
    feed(live ? 'live' : 'stale', state);
    if (live) {
      setText('quote', format(liveBid.price));
      setText('quote-time', 'Bid · ' + stamp(liveBid.at));
    } else {
      setText('quote', lastHistorical ? format(lastHistorical.close) : '—');
      setText('quote-time', lastHistorical ? 'Historical close · ' + stamp(lastHistorical.time * 1000) : 'Awaiting market data');
    }
    pairedReadout(live ? liveBid : null);
    const now = Date.now();
    const interval = frameSeconds[tf] * 1000;
    const remaining = Math.ceil((interval - now % interval) / 1000);
    setText('candle-countdown', live && forming(lastHistorical?.time, now)
      ? String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0')
      : '—');
  }

  let socket, retryTimer, socketOpenedAt, streamedAt, stopped = false, failures = 0;
  function connectBtc() {
    if (!btc || stopped || socket || typeof WebSocket !== 'function') return;
    socketOpenedAt = Date.now();
    const ws = new WebSocket('wss://data-stream.binance.vision/ws/btcusdt@ticker');
    socket = ws;
    ws.addEventListener('message', event => {
      if (stopped || socket !== ws) return;
      let raw;
      try { raw = JSON.parse(event.data); } catch { return; }
      const q = { symbol, bid:Number(raw?.b), ask:Number(raw?.a), price:Number(raw?.b),
        at:Math.min(raw?.E, Date.now()), sourceAt:raw?.E, marketState:'open' };
      if (raw?.e !== '24hrTicker' || raw.s !== symbol || !Number.isSafeInteger(q.sourceAt) ||
          q.sourceAt > Date.now() + 1000 || !Number.isFinite(q.ask) ||
          q.ask < q.bid || !freshBid(q) || q.sourceAt <= (streamedAt || 0)) return;
      streamedAt = q.sourceAt;
      failures = 0;
      if ((liveBid?.at || 0) > q.at) return;
      liveBid = q;
      marketState = 'open';
      updateChartBid();
      marketReadout();
    });
    ws.addEventListener('error', () => ws.close());
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null;
      if (!stopped && !retryTimer) {
        failures++;
        retryTimer = setTimeout(() => { retryTimer = null; connectBtc(); },
          Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
      }
    });
  }

  async function quote() {
    if (btc && socket && Date.now() - Math.max(socketOpenedAt, streamedAt || 0) > 20000) socket.close();
    if (btc && Date.now() - streamedAt <= 5000 && freshBid(liveBid)) return;
    if (quotePending) return;
    quotePending = true;
    try {
      const q = await request('/api/dashboard/quote?paired=1' + symbolQuery, AbortSignal.timeout(5000));
      if (btc && (q.symbol !== symbol || (liveBid?.at || 0) > q.at)) return;
      const live = !q.preview && !q.stale && freshBid(q) && (!q.marketState || q.marketState === 'open');
      if (isDashboard) {
        liveBid = live ? q : null;
        marketState = q.marketState === 'closed' ? 'closed' : live ? 'open' : 'unavailable';
        updateChartBid();
        marketReadout();
      }
      else feed(live ? 'live' : 'stale', q.marketState === 'closed' ? 'Market Closed' : live ? 'Market Open' : 'Quote Unavailable');
    } catch {
      if (btc && freshBid(liveBid)) return;
      liveBid = null;
      marketState = 'unavailable';
      updateChartBid();
      if (isDashboard) marketReadout();
      else feed('stale', 'Quote Unavailable');
    } finally {
      quotePending = false;
    }
  }

  function uiIcon(name) {
    const paths = {
      buy: '<path d="m3 17 7-7 4 4 7-10M15 4h6v6"/>',
      sell: '<path d="m3 7 7 7 4-4 7 10M15 20h6v-6"/>',
      Entry: '<circle cx="12" cy="12" r="8"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
      SL: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM12 8v5m0 3v1"/>',
      TP1: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
      'R:R': '<path d="M3 3v18h18M7 16l5-6 4 3 5-8"/>',
      Expiry: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
    };
    const icon = element('span', undefined, 'field-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] || '') + '</svg>';
    return icon;
  }

  function card(row, showChart) {
    const article = element('article', undefined, 'signal-card');
    article.dataset.side = row.side.toLowerCase();
    const head = element('div', undefined, 'signal-head');
    head.append(element('span', row.side + ' · XAUUSD', 'direction ' + row.side.toLowerCase()),
      element('span', row.status.toUpperCase(), 'status ' + row.status));
    head.firstElementChild.prepend(uiIcon(row.side.toLowerCase()));
    const fields = element('dl', undefined, 'signal-fields');
    const risk = Math.abs((row.entryLow + row.entryHigh) / 2 - row.sl);
    const derived = [row.entryLow, row.entryHigh, row.sl, row.tp1].every(Number.isFinite) && risk > 0
      ? Math.abs(row.tp1 - (row.entryLow + row.entryHigh) / 2) / risk : null;
    const rr = Number.isFinite(row.rr) ? row.rr : derived;
    const priceRange = [row.entryLow, row.entryHigh].every(Number.isFinite)
      ? format(row.entryLow) + (row.entryLow === row.entryHigh ? '' : ' – ' + format(row.entryHigh)) : '—';
    for (const [name, value, cls] of [
      ['Entry', priceRange, 'entry'], ['SL', format(row.sl), 'stop'], ['TP1', format(row.tp1), 'target'],
      ['R:R', Number.isFinite(rr) ? '1:' + rr.toFixed(2) : '—', ''], ['Expiry', stamp(row.expiresAt), '']
    ]) {
      const group = element('div', undefined, cls);
      const label = element('dt', name);
      label.prepend(uiIcon(name));
      group.append(label, element('dd', value));
      fields.append(group);
    }
    const meta = element('p', undefined, 'signal-meta');
    meta.append(element('span', Number.isFinite(row.id) ? '#' + row.id : 'Signal'),
      element('span', row.timeframe || 'XAUUSD'), element('span', (Number.isFinite(row.closedAt) ? 'Closed ' : 'Issued ') + stamp(row.closedAt ?? row.at)));
    if (row.setup) meta.append(element('span', row.setup));
    if (Number.isFinite(row.resultR)) meta.append(element('span', row.resultR.toFixed(2) + 'R'));
    article.append(head, fields, meta);
    if (showChart && Number.isFinite(row.id)) {
      const link = element('a', 'View on chart →', 'button');
      link.href = '/?signal=' + encodeURIComponent(row.id);
      article.append(link);
    }
    return article;
  }

  let selected = null;
  let analysisLevels = null;
  let activeSignal = null;
  let requestedSignalMissing = false;
  let showRequestedSignal = Boolean(params.get('signal'));
  const overlayNote = element('p', '', 'chart-foot');
  const restoreSignals = element('button', 'Show active scanner signal', 'button');
  restoreSignals.type = 'button';
  restoreSignals.hidden = true;
  $('chart-caption').after(overlayNote, restoreSignals);
  restoreSignals.addEventListener('click', () => {
    analysisLevels = null;
    showRequestedSignal = false;
    selected = activeSignal;
    overlays();
  });
  window.addEventListener('goldbot-analysis-levels', event => {
    if (!isDashboard || (btc && event.detail && event.detail.symbol !== symbol)) return;
    analysisLevels = event.detail;
    showRequestedSignal = false;
    selected = analysisLevels || activeSignal;
    overlays();
  });
  let chart, series, lines = [];
  let tf = 'M15';
  let candleRequest, signalRequest, currentChartTf;
  let liveBid, bidLine, candleSnapshot;
  let candleSelection;
  const bullish = '#39dc95';
  const bearish = getComputedStyle(document.documentElement).getPropertyValue('--red').trim();
  let candleUp = bullish;
  let candleDown = bearish;
  const frameSeconds = { M5: 300, M15: 900, H1: 3600, H4: 14400 };

  function candleReadout(bar) {
    setText('candle-at', bar ? stamp(bar.time * 1000) : '—');
    for (const [id, field] of [['o','open'], ['h','high'], ['l','low'], ['c','close']]) {
      setText('candle-' + id, format(bar?.[field]));
    }
  }

  function freshBid(quote) {
    const age = Date.now() - quote?.at;
    return Number.isFinite(quote?.price) && quote.price > 0 && age >= 0 && age <= 20000;
  }

  function forming(time, at) {
    const seconds = frameSeconds[tf];
    return time === Math.floor(at / 1000 / seconds) * seconds;
  }

  function updateChartBid() {
    if (!series) return;
    const candles = series.data();
    if (!freshBid(liveBid) || !candles.length) {
      if (bidLine) {
        series.removePriceLine(bidLine);
        bidLine = null;
        series.applyOptions({ lastValueVisible: true, priceLineVisible: true });
        separateOverlayLines();
      }
      candleReadout(candles.find(bar => bar.time === candleSelection) || candles.at(-1));
      return;
    }

    const last = candles.at(-1);
    const canUpdateCandle = !btc && candleSnapshot?.tf === tf && !candleSnapshot.stale &&
      liveBid.at >= candleSnapshot.cachedAt && forming(last.time, liveBid.at) && forming(last.time, Date.now());
    const close = canUpdateCandle ? liveBid.price : last.close;
    if (close !== last.close) {
      series.update({ ...last, close,
        high: Math.max(last.high, close), low: Math.min(last.low, close) });
    }

    const color = close >= last.open ? candleUp : candleDown;
    const style = { price: liveBid.price, color, axisLabelColor: color };
    if (!bidLine) {
      series.applyOptions({ lastValueVisible: false, priceLineVisible: false });
      bidLine = series.createPriceLine({ ...style, lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true, lineVisible: true });
    } else bidLine.applyOptions(style);
    separateOverlayLines();
    candleReadout(series.data().find(bar => bar.time === candleSelection) || series.data().at(-1));
  }

  function separateOverlayLines() {
    const bidPrice = bidLine && format(bidLine.options().price);
    const coincident = [];
    for (const line of lines) {
      const options = line.options();
      const overlaps = Boolean(bidPrice && format(options.price) === bidPrice);
      if (overlaps) coincident.push(options.title);
      if (options.axisLabelVisible === overlaps) {
        line.applyOptions({ axisLabelVisible: !overlaps, lineVisible: !overlaps });
      }
    }
    if (bidLine) {
      const title = coincident.length ? 'Bid · ' + coincident.join(' / ') : '';
      if (bidLine.options().title !== title) bidLine.applyOptions({ title });
    }
  }

  function overlays() {
    if (!series) return;
    lines.forEach(line => series.removePriceLine(line));
    lines = [];
    restoreSignals.hidden = !analysisLevels && !showRequestedSignal;
    overlayNote.textContent = selected
      ? analysisLevels ? 'Analysis levels · ' + symbol : 'Signal #' + selected.id + ' · ' + selected.status.toUpperCase()
      : showRequestedSignal && requestedSignalMissing ? 'Selected signal unavailable in published history.'
        : 'No active scanner signal.';
    if (!selected) return;
    const entry = selected.entryLow === selected.entryHigh
      ? [['Entry', selected.entryLow, '#f0bd62']]
      : [['Entry high', selected.entryHigh, '#f0bd62'], ['Entry low', selected.entryLow, '#f0bd62']];
    for (const [title, price, color] of [...entry, ['SL', selected.sl, bearish], ['TP1', selected.tp1, '#57d9aa']]) {
      if (Number.isFinite(price) && price > 0) {
        lines.push(series.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
      }
    }
    separateOverlayLines();
  }

  function sameCandle(a, b) {
    return a.time === b.time && a.open === b.open && a.high === b.high &&
      a.low === b.low && a.close === b.close;
  }

  function reconcileCandles(previous, next) {
    if (!previous.length || previous.length > next.length ||
        !previous.slice(0, -1).every((bar, i) => sameCandle(bar, next[i])) ||
        previous.at(-1).time !== next[previous.length - 1].time) {
      series.setData(next);
      return;
    }
    const oldLast = previous.at(-1);
    if (!sameCandle(oldLast, next[previous.length - 1])) series.update(next[previous.length - 1]);
    next.slice(previous.length).forEach(bar => series.update(bar));
  }

  async function loadCandles(reset = false) {
    if (!chart) return;
    candleRequest?.abort();
    const controller = new AbortController();
    candleRequest = controller;
    const chosen = tf;
    if (reset) {
      candleSnapshot = null;
      candleSelection = undefined;
      lastHistorical = null;
      series.setData([]);
      updateChartBid();
      marketReadout();
      $('chart-message').hidden = false;
      $('chart-message').textContent = 'Loading market candles…';
    }
    try {
      const data = await request('/api/dashboard/chart?tf=' + chosen + symbolQuery,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      if (controller.signal.aborted) return;
      if ((btc && data.symbol !== symbol) || !data.candles.length) throw new Error('No candles');
      const scale = chart.timeScale();
      const logical = scale.getVisibleLogicalRange();
      const previous = series.data();
      const visible = scale.getVisibleRange();
      const indices = new Map(data.candles.map((bar, i) => [bar.time, i]));
      const anchor = previous.findIndex(bar => indices.has(bar.time));
      const following = logical && logical.to >= previous.length - 1;
      const last = data.candles.at(-1);
      const prior = previous.at(-1);
      lastHistorical = { ...last };
      if (!btc && !reset && currentChartTf === chosen && prior?.time === last.time && forming(last.time, Date.now())) {
        last.high = Math.max(last.high, prior.high);
        last.low = Math.min(last.low, prior.low);
      }
      reconcileCandles(previous, data.candles);
      candleSnapshot = { tf: chosen, cachedAt: data.cachedAt ?? 0, stale: data.stale || data.preview };
      if (reset || !logical || currentChartTf !== chosen) {
        const last = data.candles.length - 1;
        scale.setVisibleLogicalRange({ from: Math.max(0, last - ($('candles').clientWidth < 500 ? 38 : 75)), to: last + 3 });
      } else if (following || anchor >= 0) {
        const shift = following ? data.candles.length - previous.length : indices.get(previous[anchor].time) - anchor;
        const desired = { from: logical.from + shift, to: logical.to + shift };
        const actual = scale.getVisibleLogicalRange();
        if (!actual || actual.from !== desired.from || actual.to !== desired.to)
          scale.setVisibleLogicalRange(desired);
      } else if (visible) {
        scale.setVisibleRange(visible);
      }
      currentChartTf = chosen;
      updateChartBid();
      marketReadout();
      $('chart-message').hidden = true;
      $('chart-caption').textContent = chosen + ' candlesticks · UTC' + (data.preview ? ' · Sample candles' : data.stale ? ' · Last available candles' : '');
      if (isDashboard && data.quality) window.dispatchEvent(new CustomEvent('goldbot-chart-quality', { detail: data.quality }));
    } catch {
      if (controller.signal.aborted) return;
      candleSnapshot = null;
      if (!series.data().length) {
        $('chart-message').hidden = false;
        $('chart-message').textContent = 'Market candles unavailable.';
      } else $('chart-caption').textContent = chosen + ' · Showing last received candles';
    }
  }

  function setupChart() {
    if (!window.LightweightCharts) {
      $('chart-message').textContent = 'Chart unavailable.';
      return;
    }
    chart = LightweightCharts.createChart($('candles'), {
      autoSize: true, layout: { background: { color: '#000000' }, textColor: '#bdb5a6', fontFamily: 'Inter, Segoe UI, sans-serif' },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      trackingMode: { exitMode: LightweightCharts.TrackingModeExitMode.OnTouchEnd },
      grid: { vertLines: { color: '#221f1a' }, horzLines: { color: '#221f1a' } },
      rightPriceScale: { borderColor: '#292b30' }, timeScale: { borderColor: '#292b30', timeVisible: true, shiftVisibleRangeOnNewBar: false },
      handleScale: { pinch: true, mouseWheel: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true },
      handleScroll: { horzTouchDrag: true, vertTouchDrag: true, pressedMouseMove: true, mouseWheel: true }
    });
    series = chart.addCandlestickSeries({ upColor: bullish, downColor: bearish,
      borderVisible: true, borderUpColor: bullish, borderDownColor: bearish,
      wickUpColor: bullish, wickDownColor: bearish });
    window.initGoldbotDrawings?.(chart, series, symbol);
    chart.subscribeCrosshairMove(param => {
      const candle = param.seriesData.get(series);
      candleSelection = candle ? param.time : undefined;
      candleReadout(candle ? { ...candle, time: param.time } : series.data().at(-1));
    });
    document.querySelectorAll('[data-tf]').forEach(button => button.addEventListener('click', () => {
      if (tf === button.dataset.tf) return;
      tf = button.dataset.tf;
      document.querySelectorAll('[data-tf]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      loadCandles(true);
    }));
    const scale = chart.timeScale();
    function zoom(factor) {
      const range = scale.getVisibleLogicalRange();
      if (!range) return;
      const mid = (range.from + range.to) / 2;
      const radius = Math.max(5, Math.min(110, (range.to - range.from) * factor / 2));
      scale.setVisibleLogicalRange({ from: mid - radius, to: mid + radius });
    }
    $('zoom-out').addEventListener('click', () => zoom(1.25));
    $('zoom-in').addEventListener('click', () => zoom(0.8));
    $('chart-reset').addEventListener('click', () => scale.fitContent());
    $('chart-live').addEventListener('click', () => {
      const range = scale.getVisibleLogicalRange();
      const count = series.data().length;
      if (!range || !count) return;
      const to = count + 2;
      scale.setVisibleLogicalRange({ from: to - (range.to - range.from), to });
    });
    const settings = $('chart-settings'), settingsToggle = $('chart-settings-toggle');
    settingsToggle.addEventListener('click', () => {
      settings.hidden = !settings.hidden;
      const price = chart.priceScale('right').options();
      $('chart-auto').checked = price.autoScale;
      $('chart-log').checked = price.mode === LightweightCharts.PriceScaleMode.Logarithmic;
      settingsToggle.setAttribute('aria-expanded', String(!settings.hidden));
    });
    const setColors = () => {
      candleUp = $('candle-up').value;
      candleDown = $('candle-down').value;
      series.applyOptions({ upColor: candleUp, downColor: candleDown, borderUpColor: candleUp,
        borderDownColor: candleDown, wickUpColor: candleUp, wickDownColor: candleDown });
      updateChartBid();
    };
    $('candle-up').addEventListener('input', setColors);
    $('candle-down').addEventListener('input', setColors);
    $('chart-grid').addEventListener('change', event => chart.applyOptions({ grid: {
      vertLines: { visible: event.target.checked }, horzLines: { visible: event.target.checked }
    } }));
    const priceScale = chart.priceScale('right');
    $('chart-auto').addEventListener('change', event => priceScale.applyOptions({ autoScale: event.target.checked }));
    const modes = LightweightCharts.PriceScaleMode;
    $('chart-log-option').hidden = !Number.isInteger(modes?.Logarithmic);
    $('chart-log').addEventListener('change', event => priceScale.applyOptions({
      mode: event.target.checked ? modes.Logarithmic : modes.Normal
    }));
    const frame = $('chart-frame'), toggle = $('fullscreen');
    function updateFullscreen() {
      const full = document.fullscreenElement === frame || frame.classList.contains('expanded');
      toggle.setAttribute('aria-pressed', String(full));
      toggle.setAttribute('aria-label', full ? 'Exit fullscreen' : 'Enter fullscreen');
    }
    function expand(on) {
      frame.classList.toggle('expanded', on);
      document.body.classList.toggle('chart-expanded', on);
      updateFullscreen();
    }
    toggle.addEventListener('click', async () => {
      if (document.fullscreenElement === frame) { await document.exitFullscreen(); return; }
      if (frame.classList.contains('expanded')) { expand(false); return; }
      try {
        if (!frame.requestFullscreen) throw new Error();
        await frame.requestFullscreen();
      } catch { expand(true); }
    });
    document.addEventListener('fullscreenchange', updateFullscreen);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (!settings.hidden) {
        settings.hidden = true;
        settingsToggle.setAttribute('aria-expanded', 'false');
        settingsToggle.focus();
      }
      expand(false);
    });
    loadCandles(true);
  }

  async function signals() {
    signalRequest?.abort();
    const controller = new AbortController();
    signalRequest = controller;
    const requested = new URLSearchParams(location.search).get('signal');
    const days = isDashboard ? (requested ? '90' : '30') : $('days').value;
    try {
      const data = await request('/api/dashboard/signals?days=' + days,
        AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]));
      if (controller.signal.aborted) return;
      const note = data.limited ? 'Results are limited to the available records in this period.' : '';
      if (isDashboard) {
        activeSignal = data.signals.find(row => ['open', 'pending'].includes(row.status));
        const historical = data.signals.find(row => String(row.id) === requested);
        requestedSignalMissing = !historical;
        if (!analysisLevels) {
          selected = showRequestedSignal ? historical : activeSignal;
          overlays();
        }

      } else if (isList) {
        const statuses = isHistory ? ['win', 'loss', 'expired'] : ['pending', 'open'];
        const rows = data.signals.filter(row => statuses.includes(row.status));
        $('list-note').textContent = note;
        $('signal-list').replaceChildren(...(rows.length ? rows.map(row => card(row, true)) :
          [element('p', isHistory ? 'No closed signals in this period.' : 'No active published signals.', 'empty')]));
      }
    } catch {
      if (controller.signal.aborted) return;
      if (isDashboard && analysisLevels) return;
      const target = isDashboard ? overlayNote : $('list-note');
      target.textContent = 'Published signal data temporarily unavailable.';
    }
  }

  if (!isStats) {
    if (btc) {
      connectBtc();
      window.addEventListener('pagehide', () => {
        stopped = true;
        clearTimeout(retryTimer);
        retryTimer = null;
        socket?.close();
      });
      window.addEventListener('pageshow', () => { stopped = false; connectBtc(); });
    }
    quote();
    setInterval(() => { if (!document.hidden) quote(); }, 2000);
  }
  if (isDashboard) {
    setupChart();
    setInterval(() => { if (!document.hidden) loadCandles(); }, 30000);
    setInterval(() => {
      if (document.hidden) return;
      if (marketState === 'open' && !freshBid(liveBid)) updateChartBid();
      marketReadout();
    }, 1000);
  }
  if ((isDashboard && !btc) || isList) {
    signals();
    setInterval(() => { if (!document.hidden) signals(); }, 30000);
  }
  $('days').addEventListener('change', signals);
})();
