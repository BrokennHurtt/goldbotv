'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const route = location.pathname;
  const page = ({
    '/signals': ['Signals', 'TRADING SIGNALS'],
    '/history': ['History', 'CLOSED SIGNALS'],
    '/statistics': ['Statistics', 'SCANNER PERFORMANCE'],
    '/analysis': ['AI Analysis', 'MARKET STRUCTURE']
  })[route] || ['Dashboard', 'MARKET OVERVIEW'];
  const isDashboard = page[0] === 'Dashboard';
  const isList = route === '/signals' || route === '/history';
  const isStats = route === '/statistics';
  const isAnalysis = route === '/analysis';
  const params = new URLSearchParams(location.search);
  const isHistory = route === '/history' || params.get('tab') === 'history';
  const formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const format = value => Number.isFinite(value) ? formatter.format(value) : '—';
  const stamp = value => Number.isFinite(value)
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(value) + ' UTC' : '—';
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
    $('feed').lastElementChild.textContent = label;
  }

  $('page-title').textContent = page[0];
  $('page-kicker').textContent = page[1];
  document.title = 'GOLDBOT · ' + page[0];
  document.querySelector('.nav a[href="' + (isDashboard ? '/' : isList ? '/signals' : route) + '"]')?.setAttribute('aria-current', 'page');
  $('dashboard-view').hidden = !isDashboard;
  $('list-view').hidden = !isList;
  $('statistics-view').hidden = !isStats;
  $('analysis-view').hidden = !isAnalysis;
  if (isAnalysis) $('analysis-chart').append(document.querySelector('.market-panel'));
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

  async function quote() {
    try {
      const q = await request('/api/dashboard/quote', AbortSignal.timeout(5000));
      if (!Number.isFinite(q.price)) throw new Error('Quote unavailable');
      const live = Number.isFinite(q.at) && Date.now() - q.at <= 20000;
      if (isDashboard || isAnalysis) {
        $('quote').textContent = format(q.price);
        $('quote-time').textContent = Number.isFinite(q.at) ? stamp(q.at) : 'Last available quote';
      }
      feed(live ? 'live' : 'stale', live ? 'Live market feed' : 'Last available quote');
    } catch {
      feed('stale', 'Quote unavailable');
    }
  }

  function card(row, showChart) {
    const article = element('article', undefined, 'signal-card');
    const head = element('div', undefined, 'signal-head');
    head.append(element('span', row.side + ' · XAUUSD', 'direction ' + row.side.toLowerCase()),
      element('span', row.status.toUpperCase(), 'status ' + row.status));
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
      group.append(element('dt', name), element('dd', value));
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

  function metrics(target, s) {
    const resolved = s.win + s.loss;
    target.replaceChildren(...[
      ['Win rate', resolved ? Math.round(100 * s.win / resolved) + '%' : '—'],
      ['Wins', String(s.win)], ['Losses', String(s.loss)], ['Net R', s.scored ? s.netR.toFixed(2) + 'R' : '—']
    ].map(([title, value]) => {
      const box = element('div', undefined, 'metric');
      box.append(element('small', title), element('strong', value));
      return box;
    }));
  }

  let selected = null;
  const overlayNote = element('p', '', 'chart-foot');
  $('chart-caption').after(overlayNote);
  window.addEventListener('goldbot-analysis-levels', event => {
    if (!isAnalysis) return;
    selected = event.detail;
    overlays();
  });
  let chart, series, lines = [];
  let tf = 'M15';
  let candleRequest, signalRequest, currentChartTf;

  function overlays() {
    if (!series) return;
    lines.forEach(line => series.removePriceLine(line));
    lines = [];
    overlayNote.textContent = selected
      ? isAnalysis ? 'Analysis levels · XAUUSD' : 'Signal #' + selected.id + ' · ' + selected.status.toUpperCase()
      : '';
    if (!selected) return;
    const entry = selected.entryLow === selected.entryHigh
      ? [['Entry', selected.entryLow, '#f0bd62']]
      : [['Entry high', selected.entryHigh, '#f0bd62'], ['Entry low', selected.entryLow, '#f0bd62']];
    for (const [title, price, color] of [...entry, ['SL', selected.sl, '#ff8f9e'], ['TP1', selected.tp1, '#57d9aa']]) {
      if (Number.isFinite(price) && price > 0) {
        lines.push(series.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
      }
    }
  }

  async function loadCandles(reset = false) {
    if (!chart) return;
    candleRequest?.abort();
    const controller = new AbortController();
    candleRequest = controller;
    const chosen = tf;
    if (reset) {
      series.setData([]);
      $('chart-message').hidden = false;
      $('chart-message').textContent = 'Loading market candles…';
    }
    try {
      const data = await request('/api/dashboard/chart?tf=' + chosen,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      if (controller.signal.aborted) return;
      if (!data.candles.length) throw new Error('No candles');
      const scale = chart.timeScale();
      const visible = !reset && currentChartTf === chosen ? scale.getVisibleRange() : null;
      const logical = scale.getVisibleLogicalRange();
      const oldLength = series.data().length;
      const atRight = logical && logical.to >= oldLength - 2;
      series.setData(data.candles);
      if (!visible) {
        const last = data.candles.length - 1;
        scale.setVisibleLogicalRange({ from: Math.max(0, last - ($('candles').clientWidth < 500 ? 38 : 75)), to: last + 3 });
      } else if (atRight) {
        const last = data.candles.length - 1, span = logical.to - logical.from;
        scale.setVisibleLogicalRange({ from: last + 3 - span, to: last + 3 });
      } else {
        scale.setVisibleRange(visible);
      }
      currentChartTf = chosen;
      $('chart-message').hidden = true;
      $('chart-caption').textContent = chosen + ' candlesticks · UTC' + (data.stale ? ' · Last available candles' : '');
      if (isAnalysis && data.quality) window.dispatchEvent(new CustomEvent('goldbot-chart-quality', { detail: data.quality }));
    } catch {
      if (controller.signal.aborted) return;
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
      autoSize: true, layout: { background: { color: '#0b1424' }, textColor: '#9caec8', fontFamily: 'system-ui' },
      grid: { vertLines: { color: '#16263d' }, horzLines: { color: '#16263d' } },
      rightPriceScale: { borderColor: '#24324a' }, timeScale: { borderColor: '#24324a', timeVisible: true },
      handleScale: { pinch: true, mouseWheel: true, axisPressedMouseMove: true },
      handleScroll: { horzTouchDrag: true, vertTouchDrag: false, pressedMouseMove: true, mouseWheel: true }
    });
    series = chart.addCandlestickSeries({ upColor: '#45cfa4', downColor: '#ee7188',
      borderVisible: false, wickUpColor: '#45cfa4', wickDownColor: '#ee7188' });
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
    document.addEventListener('keydown', event => { if (event.key === 'Escape') expand(false); });
    loadCandles(true);
  }

  async function signals() {
    signalRequest?.abort();
    const controller = new AbortController();
    signalRequest = controller;
    const requested = new URLSearchParams(location.search).get('signal');
    const days = isDashboard ? (requested ? '90' : '30') : $(isStats ? 'stats-days' : 'days').value;
    try {
      const data = await request('/api/dashboard/signals?days=' + days,
        AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]));
      if (controller.signal.aborted) return;
      const note = data.limited ? 'Results are limited to the available records in this period.' : '';
      if (isDashboard) {
        selected = requested ? data.signals.find(row => String(row.id) === requested)
          : data.signals.find(row => ['open', 'pending'].includes(row.status));
        overlays();
        if (requested && !selected) overlayNote.textContent = 'Selected signal unavailable in published history.';
        if (requested) {
          const overview = await request('/api/dashboard/signals?days=30', controller.signal);
          if (!controller.signal.aborted) metrics($('overview-metrics'), overview.stats);
        } else metrics($('overview-metrics'), data.stats);
      } else if (isList) {
        const statuses = isHistory ? ['win', 'loss', 'expired'] : ['pending', 'open'];
        const rows = data.signals.filter(row => statuses.includes(row.status));
        $('list-note').textContent = note;
        $('signal-list').replaceChildren(...(rows.length ? rows.map(row => card(row, true)) :
          [element('p', isHistory ? 'No closed signals in this period.' : 'No active published signals.', 'empty')]));
      } else if (isStats) {
        metrics($('stats-metrics'), data.stats);
        const groups = Object.entries(data.stats).filter(([key]) => ['win','loss','expired','open','pending'].includes(key));
        const total = groups.reduce((sum, [, count]) => sum + count, 0);
        $('stats-outcomes').replaceChildren(...groups.map(([key, count]) => {
          const row = element('div', undefined, 'outcome');
          const progress = element('progress');
          progress.max = total || 1;
          progress.value = count;
          progress.setAttribute('aria-label', key + ': ' + count);
          row.append(element('span', key.toUpperCase()), progress, element('span', String(count)));
          return row;
        }));
        $('stats-note').textContent = 'Win rate uses resolved WIN and LOSS signals. ' + note;
      }
    } catch {
      if (controller.signal.aborted) return;
      const target = isDashboard ? overlayNote : $(isStats ? 'stats-note' : 'list-note');
      target.textContent = 'Published signal data temporarily unavailable.';
    }
  }

  quote();
  setInterval(() => { if (!document.hidden) quote(); }, 5000);
  if (isDashboard || isAnalysis) {
    setupChart();
    setInterval(() => { if (!document.hidden) loadCandles(); }, 30000);
  }
  if (isDashboard || isList || isStats) {
    signals();
    setInterval(() => { if (!document.hidden) signals(); }, 30000);
  }
  $('days').addEventListener('change', signals);
  $('stats-days').addEventListener('change', signals);
})();
