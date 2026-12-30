'use strict';

(() => {
  if (location.pathname !== '/analysis') return;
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
  let pendingAction = null;
  let image = null;
  let imageRead = 0;
  let busy = false;

  function tab(showImage, updateUrl) {
    $('market-analysis').hidden = showImage;
    $('image-analysis').hidden = !showImage;
    $('market-tab').removeAttribute('aria-current');
    $('image-tab').removeAttribute('aria-current');
    $(showImage ? 'image-tab' : 'market-tab').setAttribute('aria-current', 'page');
    if (updateUrl) history.replaceState(null, '', showImage ? '/analysis?tab=image' : '/analysis');
  }
  tab(new URLSearchParams(location.search).get('tab') === 'image', false);
  for (const [id, imageMode] of [['market-tab', false], ['image-tab', true]]) {
    $(id).addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      tab(imageMode, true);
    });
  }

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

  function result(target, payload, updateChart) {
    const s = payload.signal ?? payload;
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
    card.append(head, rows, summary);
    target.replaceChildren(card);
    if (updateChart) window.dispatchEvent(new CustomEvent('goldbot-analysis-levels', {
      detail: side === 'pending' || payload.historical ? null : { entryLow, entryHigh, sl, tp1 }
    }));
  }

  const receiptKey = 'goldbot-v2-market-request';
  async function run(action) {
    if (busy) return;
    const name = action === 'image' ? 'image' : 'market';
    const message = $(name + '-message');
    if (action === 'image' && !image) { message.textContent = 'Choose or paste a chart image first.'; return; }
    if (!authorization) { showAuth(action); return; }
    busy = true;
    const controls = [$('market-run'), $('free-analysis'), $('image-run')];
    controls.forEach(control => { control.disabled = true; });
    let requestId, existing;
    try {
      message.textContent = 'Working…';
      const options = { headers: { Authorization: authorization, Accept: 'application/json' }, cache: 'no-store' };
      let url = '/api/analyze';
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
          options.body = JSON.stringify({ symbol: 'XAUUSD' });
        }
      }
      const response = await fetch(url, options);
      if (response.status === 401 || response.status === 403) {
        if (requestId && !existing) sessionStorage.removeItem(receiptKey);
        authorization = null;
        message.textContent = 'Website credentials were not accepted.';
        return;
      }
      const payload = await response.json();
      if (response.status === 202 && payload.processing) {
        message.textContent = 'Analysis is running. Select Analyze to check the same request.';
        return;
      }
      if (requestId && payload.requestId !== requestId) throw new Error('Connection interrupted. Select Analyze to check the saved request.');
      if (requestId && response.status === 404) {
        sessionStorage.removeItem(receiptKey);
        throw new Error('Saved analysis is no longer available. Select Analyze to start another.');
      }
      if (!response.ok || payload.error) {
        if (requestId) sessionStorage.removeItem(receiptKey);
        throw new Error(typeof payload.error === 'string' ? payload.error : 'Analysis unavailable.');
      }
      if (requestId) sessionStorage.removeItem(receiptKey);
      result($(name + '-result'), payload, name === 'market');
      message.textContent = payload.historical ? 'Historical analysis result.' : 'Analysis complete.';
    } catch (error) {
      message.textContent = error.message || 'Analysis unavailable.';
    } finally {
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
  news();
  setInterval(() => { if (!document.hidden) news(); }, 120000);
})();
