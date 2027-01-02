'use strict';

(() => {
  const dashboardMode = ['/', '/dashboard'].includes(location.pathname);
  if (!dashboardMode && location.pathname !== '/analysis') return;
  const $ = id => document.getElementById(id);
  const make = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const numeric = value => value == null || value === '' ? null : Number(value);
  const format = value => Number.isFinite(value) && value > 0 ? money.format(value) : '—';
  let authorization = null;
  let sessionActive = false;
  let sessionCheck;
  const sessionRoute = '/api/analysis-session';
  const sessionHeaders = { 'X-Goldbot-Analysis': '1' };
  const signOut = $('analysis-sign-out');
  function setSession(active) {
    sessionActive = active;
    signOut.hidden = !active;
    if (active) {
      authorization = null;
      sessionStorage.setItem('goldbot-analysis-session-hint', '1');
    } else {
      sessionStorage.removeItem('goldbot-analysis-session-hint');
    }
  }
  function checkSession() {
    sessionCheck ??= fetch(sessionRoute, { headers: sessionHeaders, cache: 'no-store', signal: AbortSignal.timeout(4000) })
      .then(async response => {
        if (response.ok) setSession((await response.json()).active === true);
      }).catch(() => {}).finally(() => { sessionCheck = null; });
    return sessionCheck;
  }
  signOut.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    const message = $('analysis-session-message');
    try {
      const response = await fetch(sessionRoute, { method: 'DELETE', headers: sessionHeaders, signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error('Sign-out failed');
      authorization = null;
      setSession(false);
      message.textContent = 'Signed out of analysis.';
    } catch {
      message.textContent = 'Could not sign out. Try again.';
    } finally {
      busy = false;
    }
  });
  if (sessionStorage.getItem('goldbot-analysis-session-hint') === '1') checkSession();
  let pendingAction = null;
  let image = null;
  let imageRead = 0;
  let busy = false;

  $('market-analysis').hidden = !dashboardMode;
  $('image-analysis').hidden = dashboardMode;
  $('market-tab').hidden = true;
  $('image-tab').setAttribute('aria-current', 'page');
  function showAuth(action) {
    pendingAction = action;
    $('analysis-auth').showModal();
  }
  $('analysis-auth').addEventListener('close', () => { pendingAction = null; $('analysis-password').value = ''; });
  $('cancel-auth').addEventListener('click', () => $('analysis-auth').close());
  $('analysis-auth-form').addEventListener('submit', event => {
    event.preventDefault();
    const text = $('analysis-user').value + ':' + $('analysis-password').value;
    authorization = 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const action = pendingAction;
    pendingAction = null;
    $('analysis-password').value = '';
    $('analysis-auth').close();
    if (action) run(action);
  });

  let adaptiveExpiry;
  function result(target, payload, updateChart) {
    if (updateChart) clearTimeout(adaptiveExpiry);
    let s = payload.signal ?? payload;
    if (Object.hasOwn(s, 'trade_plan')) {
      const plan = s.trade_plan;
      const active = plan && !payload.historical && Number.isFinite(payload.at) && Date.now() < payload.at + plan.valid_minutes * 60000 &&
        ['BUY','SELL'].includes(plan.side) && (s.verdict === plan.side || (s.verdict === 'WAIT' && plan.order_type === 'LIMIT'));
      const mid = active ? (plan.entry_low + plan.entry_high) / 2 : 0;

      s = {
        ...s,
        verdict: active ? s.verdict : 'WAIT',
        pending: active && plan.order_type === 'LIMIT' ? {
          ...plan,
          side: plan.side + '_LIMIT'
        } : null,
        entry: active ? {
          low: plan.entry_low,
          high: plan.entry_high
        } : {},
        stop_loss: active ? plan.stop_loss : null,
        tp1: active ? plan.tp1 : null,
        rr_tp1: active ? Math.abs(plan.tp1-mid) /
          Math.abs(mid-plan.stop_loss) : null,
        valid_until: active ?
          payload.at + plan.valid_minutes * 60000 : null,
        macro: {text:s.market_regime}
      };
    }
    const p = s.pending;
    const entry = p ? { low: p.entry_low, high: p.entry_high } : s.entry ?? {};
    const entryLow = numeric(entry.low), entryHigh = numeric(entry.high);
    const sl = numeric(p?.stop_loss ?? s.stop_loss), tp1 = numeric(p?.tp1 ?? s.tp1);
    const rr = numeric(p?.rr_tp1 ?? s.rr_tp1);
    const direction = String(p?.side ?? s.verdict ?? 'WAIT').replaceAll('_', ' ').toUpperCase();
    const side = direction.startsWith('BUY') ? 'buy' : direction.startsWith('SELL') ? 'sell' : 'pending';
    const valid = numeric(p?.valid_until ?? s.valid_until);
    const card = make('article', undefined, 'signal-card');
    const head = make('div', undefined, 'signal-head');
    head.append(make('span', direction, 'direction ' + side));
    if (Number.isFinite(numeric(s.confidence))) head.append(make('span', s.confidence + '% confidence', 'status'));
    const rows = make('dl', undefined, 'signal-fields');
    const range = Number.isFinite(entryLow) && Number.isFinite(entryHigh) && entryLow !== entryHigh
      ? format(entryLow) + ' – ' + format(entryHigh) : format(entryLow ?? entryHigh);
    for (const [label, value, cls] of [
      ['Entry', range, 'entry'], ['SL', format(sl), 'stop'], ['TP1', format(tp1), 'target'],
      ['R:R', rr > 0 ? '1:' + rr.toFixed(2) : '—', ''],
      ['Expiry', valid > 0 ? new Date(valid).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '—', '']
    ]) {
      const item = make('div', undefined, cls);
      item.append(make('dt', label), make('dd', value));
      rows.append(item);
    }
    const summary = make('div', undefined, 'analysis-summary');
    for (const [label, value] of [
      ['Market bias', [s.macro?.stance, s.macro?.text].filter(Boolean).join(' · ')],
      ['Trigger', p?.trigger], ['Rationale', s.rationale], ['Invalidation', s.invalidation]
    ]) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const line = make('p');
      line.append(make('b', label + ' '), document.createTextNode(value));
      summary.append(line);
    }
    if (Array.isArray(s.evidence) && s.evidence.length) {
      summary.append(make('h4', 'AI Evidence'));
      for (const e of s.evidence) {
        const line = make('p');
        line.append(
          make('b', e.tf + ' - ' + e.concept + ': '),
          document.createTextNode(e.description + ' (' + e.timestamp + ')')
        );
        summary.append(line);
      }
    }
    card.append(head, rows, summary);
    target.replaceChildren(card);
    target.dataset.hasResult = 'true';
    if (updateChart) {
      const adaptive = Object.hasOwn(payload.signal ?? payload, 'trade_plan');
      const open = side !== 'pending' && !payload.historical &&
        (!adaptive || (Number.isFinite(valid) && valid > Date.now()));
      window.dispatchEvent(new CustomEvent('goldbot-analysis-levels', {
        detail: open ? { entryLow, entryHigh, sl, tp1, ...(btc ? { symbol:payload.symbol } : {}) } : null
      }));
      if (adaptive && open) {
        adaptiveExpiry = setTimeout(() => {
          result(target, { ...payload, historical: true }, true);
          markHistorical(target, true);
        }, Math.min(valid - Date.now(), 2147483647));
      }
    }
  }

  const btc = dashboardMode && new URLSearchParams(location.search).get('symbol') === 'BTCUSDT';
  const marketSymbol = btc ? 'BTCUSDT' : 'XAUUSD';
  const receiptKey = btc ? 'goldbot-v2-market-request-BTCUSDT' : 'goldbot-v2-market-request';
  if (btc) $('free-analysis').hidden = true;
  const actions = { market: $('market-run'), free: $('free-analysis'), image: $('image-run') };
  const requestTimeout = 120000;

  function loading(name, action) {
    const button = actions[action];
    const label = Array.from(button.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    const original = label.textContent;
    label.textContent = 'Analyzing...';
    button.dataset.loading = action;
    button.prepend(make('span', undefined, 'analysis-spinner'));

    const progress = make('div', undefined, 'analysis-progress');
    progress.dataset.action = action;
    const status = make('div', undefined, 'analysis-progress-label');
    const description = make('span', name === 'image' ? 'AI is analyzing your chart...' : 'AI is analyzing ' + marketSymbol + '...');
    description.setAttribute('role', 'status');
    const elapsed = make('span', '0s');
    elapsed.setAttribute('aria-hidden', 'true');
    status.append(description, elapsed);
    const bar = make('div', undefined, 'analysis-progress-track');
    bar.setAttribute('aria-hidden', 'true');
    bar.append(make('span'));
    progress.append(status, bar);
    $(name + '-message').after(progress);

    const target = $(name + '-result');
    if (target.dataset.hasResult) markHistorical(target, true);
    if (name === 'market') window.dispatchEvent(new CustomEvent('goldbot-analysis-levels', { detail: null }));
    const start = performance.now();
    const timer = setInterval(() => {
      elapsed.textContent = Math.floor((performance.now() - start) / 1000) + 's';
    }, 1000);
    return () => {
      clearInterval(timer);
      progress.remove();
      button.querySelector('.analysis-spinner').remove();
      delete button.dataset.loading;
      label.textContent = original;
    };
  }

  function markHistorical(target, historical) {
    target.querySelector('.analysis-history-label')?.remove();
    if (historical) target.prepend(make('p', 'Historical', 'analysis-history-label'));
  }
  async function run(action) {
    if (busy) return;
    const name = action === 'image' ? 'image' : 'market';
    const message = $(name + '-message');
    if (action === 'image' && !image) { message.textContent = 'Choose or paste a chart image first.'; return; }
    if (!authorization && !sessionActive) {
      busy = true;
      await checkSession();
      busy = false;
      if (!sessionActive) { showAuth(action); return; }
    }
    busy = true;
    const controls = Object.values(actions);
    controls.forEach(control => { control.disabled = true; });
    let requestId, existing, finishLoading, deadline;
    const controller = new AbortController();
    function status(text, state) {
      message.textContent = text;
      message.dataset.state = state;
    }
    try {
      const options = { headers: { ...sessionHeaders, Accept: 'application/json' },
        cache: 'no-store', signal: controller.signal };
      if (authorization) options.headers.Authorization = authorization;
      let url = btc ? '/api/analyze?symbol=BTCUSDT' : '/api/analyze';
      if (action === 'free') {
        url = '/api/free?symbol=XAUUSD&tf=M15';
      } else if (action === 'image') {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify({ symbol: 'XAUUSD', image });
      } else {
        existing = sessionStorage.getItem(receiptKey);
        requestId = existing || crypto.randomUUID();
        sessionStorage.setItem(receiptKey, requestId);
        options.headers['x-analysis-request-id'] = requestId;
        options.method = existing ? 'GET' : 'POST';
        if (!existing) {
          options.headers['Content-Type'] = 'application/json';
          options.body = JSON.stringify({ symbol: marketSymbol });
        }
      }
      status('', 'loading');
      finishLoading = loading(name, action);
      deadline = setTimeout(() => controller.abort(), requestTimeout);
      const response = await fetch(url, options);
      if (response.headers.get('X-Goldbot-Session') === 'active') setSession(true);
      if (response.status === 401 || response.status === 403) {
        if (requestId && !existing) sessionStorage.removeItem(receiptKey);
        authorization = null;
        setSession(false);
        status('Website credentials were not accepted.', 'error');
        return;
      }
      const payload = await response.json();
      if (response.status === 202 && payload.processing) {
        status('Analysis is running. Select Analyze to check the same request.', 'pending');
        return;
      }
      if (requestId && response.status === 404) {
        sessionStorage.removeItem(receiptKey);
        throw new Error('Saved analysis is no longer available. Select Analyze to start another.');
      }
      if (requestId && payload.requestId !== requestId) throw new Error('Connection interrupted. Select Analyze to check the saved request.');
      if (!response.ok || payload.error) {
        if (requestId) sessionStorage.removeItem(receiptKey);
        throw new Error(typeof payload.error === 'string' ? payload.error : 'Analysis unavailable.');
      }
      if (requestId) sessionStorage.removeItem(receiptKey);
      if (btc && action === 'market' && payload.symbol !== marketSymbol) throw new Error('Unexpected instrument in analysis result.');
      const target = $(name + '-result');
      result(target, payload, name === 'market');
      markHistorical(target, Boolean(payload.historical));
      status(payload.historical ? 'Historical analysis result.' : 'Analysis complete.', 'success');
    } catch (error) {
      status(controller.signal.aborted
        ? (requestId ? 'Analysis timed out. Select Analyze to check the same request.' : 'Analysis timed out. No automatic retry was sent.')
        : error instanceof TypeError
          ? (requestId ? 'Connection lost. Select Analyze to check the same request.' : 'Connection lost. No automatic retry was sent.')
          : (error.message || 'Analysis unavailable.'), 'error');
    } finally {
      clearTimeout(deadline);
      finishLoading?.();
      busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  }

  $('market-run').addEventListener('click', () => run('market'));
  $('free-analysis').addEventListener('click', () => run('free'));
  $('image-run').addEventListener('click', () => run('image'));

  function readImage(file) {
    if (!file) return;
    const ticket = ++imageRead;
    image = null;
    $('image-preview').hidden = true;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      $('image-message').textContent = 'Choose a PNG, JPEG, WebP, or GIF no larger than 8 MB.';
      $('chart-image').value = '';
      return;
    }
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (ticket !== imageRead) return;
      image = reader.result;
      $('preview-image').src = image;
      $('image-preview').hidden = false;
      $('image-message').textContent = 'Image ready to analyze.';
    });
    reader.addEventListener('error', () => {
      if (ticket === imageRead) $('image-message').textContent = 'Could not read the image.';
    });
    reader.readAsDataURL(file);
  }
  $('chart-image').addEventListener('change', event => readImage(event.target.files[0]));
  $('image-drop').addEventListener('dragover', event => event.preventDefault());
  $('image-drop').addEventListener('drop', event => {
    event.preventDefault();
    readImage(event.dataTransfer.files[0]);
  });
  $('image-paste').addEventListener('paste', event => {
    event.preventDefault();
    const item = Array.from(event.clipboardData?.items || []).find(part => part.kind === 'file');
    if (item) readImage(item.getAsFile());
    else $('image-message').textContent = 'The clipboard does not contain an image.';
  });
  $('clear-image').addEventListener('click', () => {
    imageRead++;
    image = null;
    $('preview-image').removeAttribute('src');
    $('image-preview').hidden = true;
    $('chart-image').value = '';
    $('image-message').textContent = '';
  });

  window.addEventListener('goldbot-chart-quality', event => {
    const q = event.detail;
    $('market-quality').textContent = 'Market quality: ' + q.level + ' · ' + q.score +
      (Array.isArray(q.reasons) && q.reasons.length ? ' · ' + q.reasons.join(', ') : '');
  });
  async function news() {
    try {
      const response = await fetch('/api/news', { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      const data = await response.json();
      $('analysis-news-status').textContent = data.label || '';
      $('analysis-news').replaceChildren(...(data.events?.length ? data.events.map(event => {
        const when = Number(event.ts);
        const time = Number.isFinite(when) && when > 0 ? new Date(when).toISOString().slice(11, 16) + ' UTC · ' : '';
        return make('li', time + (event.title || 'USD event'));
      }) : [make('li', 'No upcoming USD events in the feed.')]));
    } catch {
      $('analysis-news-status').textContent = 'News temporarily unavailable.';
    }
  }
  if (dashboardMode) news();
  setInterval(() => { if (dashboardMode && !document.hidden) news(); }, 120000);
})();
