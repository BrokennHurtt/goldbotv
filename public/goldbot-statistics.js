'use strict';

(() => {
  const day = 86400000;
  const resolved = row => row.status === 'win' || row.status === 'loss';
  const validTime = value => Number.isFinite(value) && value > 0 && value <= 8640000000000000;
  const session = at => {
    const hour = new Date(at).getUTCHours();
    return hour < 8 ? 'Asia' : hour < 13 ? 'London' : 'New York';
  };
  const isoDay = at => new Date(at).toISOString().slice(0, 10);
  const formatR = value => value === null ? 'N/A' : (value > 0 ? '+' : '') + (Math.round(value * 100) / 100).toFixed(2) + ' R';
  const percent = value => value === null ? 'N/A' : value.toFixed(1) + '%';

  function summarize(rows) {
    const closed = rows.filter(resolved);
    const wins = closed.filter(row => row.status === 'win').length;
    const haveResults = closed.length > 0 && closed.every(row => Number.isFinite(row.resultR));
    return {
      total: rows.length, wins, losses: closed.length - wins,
      rate: closed.length ? wins / closed.length * 100 : null,
      net: haveResults ? closed.reduce((sum, row) => sum + row.resultR, 0) : null,
    };
  }

  function analytics(rows) {
    const totals = summarize(rows);
    const closed = rows.filter(resolved);
    const chronological = [...closed].sort((a, b) => a.closedAt - b.closedAt || a.id - b.id);
    const ordered = closed.every(row => validTime(row.closedAt)) &&
      chronological.every((row, index) => !index || row.closedAt !== chronological[index - 1].closedAt ||
        row.status === chronological[index - 1].status);
    const timed = chronological.filter(row => validTime(row.closedAt));
    const daily = new Map();
    const curve = [];
    let winStreak = 0, lossStreak = 0, run = 0, previous;
    let equity = 0, peak = 0, maxDrawdown = 0, grossWin = 0, grossLoss = 0;
    for (const row of chronological) {
      run = row.status === previous ? run + 1 : 1;
      previous = row.status;
      if (row.status === 'win') winStreak = Math.max(winStreak, run);
      else lossStreak = Math.max(lossStreak, run);
      grossWin += Math.max(0, row.resultR ?? 0);
      grossLoss += Math.max(0, -(row.resultR ?? 0));
    }
    // Group simultaneous closures. Their intra-timestamp equity ordering is unknown.
    const changes = new Map();
    for (const row of timed) {
      const key = isoDay(row.closedAt);
      const entry = daily.get(key) || { count: 0, r: 0 };
      entry.count++;
      entry.r = entry.r === null || !Number.isFinite(row.resultR) ? null : entry.r + row.resultR;
      daily.set(key, entry);
      if (Number.isFinite(row.resultR)) changes.set(row.closedAt, (changes.get(row.closedAt) || 0) + row.resultR);
    }
    if (totals.net !== null && timed.length === closed.length) {
      const first = timed[0].closedAt;
      curve.push({ at: first - 1, equity: 0, drawdown: 0 });
      for (const [at, change] of changes) {
        equity += change;
        peak = Math.max(peak, equity);
        maxDrawdown = Math.max(maxDrawdown, peak - equity);
        curve.push({ at, equity, drawdown: equity - peak });
      }
    }
    return {
      totals, daily, curve,
      calendarAvailable: timed.length === closed.length,
      drawdown: curve.length ? maxDrawdown : null,
      factor: totals.net !== null && grossLoss > 0 ? grossWin / grossLoss : null,
      counts: ['win', 'loss', 'expired', 'open', 'pending'].map(status =>
        rows.filter(row => row.status === status).length),
      sessions: ['Asia', 'London', 'New York'].map(name => [name, summarize(rows.filter(row => session(row.at) === name))]),
      sides: ['BUY', 'SELL'].map(name => [name, summarize(rows.filter(row => row.side === name))]),
      streaks: closed.length && ordered ? [winStreak, lossStreak] : [null, null],
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { analytics, formatR, session };
    return;
  }
  if (location.pathname !== '/statistics') return;

  const byId = id => document.getElementById(id);
  const node = (tag, value, className) => {
    const el = document.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  };
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };
  const dates = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const months = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const titleCase = ['Win', 'Loss', 'Expired', 'Open', 'Pending'];
  const colors = ['#39dc95', '#f05252', '#e2c48d', '#799cb6', '#8c869b'];
  let current;
  let activeRequest;
  let calendarMonth;
  let period = '30';
  const buttons = [...document.querySelectorAll('[data-period]')];

  function plot(id, points, key) {
    const target = byId(id);
    target.replaceChildren();
    if (!points.length) {
      target.append(node('p', 'N/A · no complete realized-R series', 'analytics-empty'));
      return;
    }
    const root = svg('svg', { viewBox: '0 0 600 200', 'aria-hidden': 'true' });
    const values = points.map(item => item[key]);
    const low = Math.min(0, ...values);
    const high = Math.max(0, ...values);
    const minAt = points[0].at;
    const duration = Math.max(points.at(-1).at - minAt, 1);
    const x = at => 5 + (at - minAt) * 590 / duration;
    const y = value => 16 + (high - value) * 164 / (high - low || 1);
    const path = points.map((point, index) => index
      ? 'H' + x(point.at) + ' V' + y(point[key])
      : 'M' + x(point.at) + ' ' + y(point[key])).join(' ');
    for (let i = 0; i < 5; i++) {
      const lineY = 16 + i * 41;
      root.append(svg('line', { x1: 0, x2: 600, y1: lineY, y2: lineY, class: 'plot-grid' }));
    }
    const gradient = svg('linearGradient', { id: 'fill-' + id, x2: '0%', y2: '100%' });
    gradient.append(svg('stop', { offset: '0%', 'stop-opacity': '.27', 'stop-color': 'currentColor' }),
      svg('stop', { offset: '100%', 'stop-opacity': '0', 'stop-color': 'currentColor' }));
    const defs = svg('defs', {});
    defs.append(gradient);
    root.append(defs, svg('path', { d: path + ' L595 180 L5 180 Z', fill: 'url(#fill-' + id + ')' }),
      svg('path', { d: path, class: 'plot-line' }));
    const marker = svg('circle', { r: 5, class: 'plot-marker' });
    root.append(marker);
    const tooltip = node('output', undefined, 'plot-tooltip');
    const axis = node('div', undefined, 'plot-axis');
    axis.append(node('span', dates.format(points[0].at)), node('span', dates.format(points.at(-1).at)));
    root.classList.add(key === 'drawdown' ? 'drawdown-line' : 'equity-line');
    const cursor = node('input', undefined, 'plot-cursor');
    cursor.type = 'range';
    cursor.min = 0;
    cursor.max = points.length - 1;
    cursor.setAttribute('aria-label', key === 'drawdown' ? 'Inspect drawdown' : 'Inspect equity curve');
    function select(index) {
      const point = points[index];
      cursor.value = index;
      tooltip.textContent = dates.format(point.at) + ' · ' + formatR(point[key]);
      cursor.setAttribute('aria-valuetext', tooltip.textContent);
      marker.setAttribute('cx', x(point.at));
      marker.setAttribute('cy', y(point[key]));
    }
    root.addEventListener('pointermove', event => {
      const bounds = root.getBoundingClientRect();
      const wanted = minAt + duration * (event.clientX - bounds.left) / bounds.width;
      let left = 0, right = points.length - 1;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (wanted > (points[middle].at + points[middle + 1].at) / 2) left = middle + 1;
        else right = middle;
      }
      select(left);
    });
    cursor.addEventListener('input', () => select(Number(cursor.value)));
    select(points.length - 1);
    target.append(tooltip, root, axis, cursor);
  }

  function breakdown(id, items) {
    const list = node('dl', undefined, 'analytics-list');
    for (const [label, value] of items) {
      const line = node('div');
      line.append(node('dt', label), node('dd', value));
      list.append(line);
    }
    byId(id).replaceChildren(list);
  }

  function renderCalendar() {
    if (!current) return;
    const { daily, calendarAvailable, asOf, earliest } = current;
    const root = byId('trading-calendar');
    root.replaceChildren();
    byId('calendar-month').textContent = months.format(calendarMonth);
    const year = new Date(calendarMonth).getUTCFullYear();
    const month = new Date(calendarMonth).getUTCMonth();
    const next = Date.UTC(year, month + 1, 1);
    byId('calendar-prev').disabled = calendarMonth <= earliest;
    byId('calendar-next').disabled = next > asOf;
    for (const label of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) root.append(node('span', label, 'calendar-weekday'));
    for (let i = 0; i < (new Date(calendarMonth).getUTCDay() + 6) % 7; i++) root.append(node('span'));
    byId('calendar-day').textContent = calendarAvailable ? 'Select a date for its realized result.' : 'N/A · some outcomes lack a closure timestamp.';
    for (let date = calendarMonth; date < next; date += day) {
      const activity = daily.get(isoDay(date));
      const button = node('button', String(new Date(date).getUTCDate()));
      button.type = 'button';
      const reported = calendarAvailable && activity;
      const label = reported ? formatR(activity.r) : '—';
      button.append(node('small', label === '—' || label === 'N/A' ? label : label.replace(' R', '')));
      button.dataset.tone = reported && activity.r ? (activity.r > 0 ? 'up' : 'down') : 'neutral';
      button.setAttribute('aria-label', dates.format(date) + ', ' + (reported ? label : 'no reported result'));
      button.addEventListener('click', () => {
        root.querySelector('[aria-pressed=true]')?.removeAttribute('aria-pressed');
        button.setAttribute('aria-pressed', 'true');
        byId('calendar-day').textContent = dates.format(date) + ' · ' +
          (reported ? label + ' · ' + activity.count + ' resolved' : 'No available realized result');
      });
      root.append(button);
    }
  }

  function render({ signals, asOf }) {
    const data = analytics(signals);
    const { totals, counts, curve, sessions, sides, streaks } = data;
    byId('realized-return').textContent = formatR(totals.net);
    byId('stats-metrics').replaceChildren(...[
      ['Win Rate', percent(totals.rate)], ['Profit Factor', data.factor === null ? 'N/A' : data.factor.toFixed(2)],
      ['Maximum Drawdown', formatR(data.drawdown === null ? null : -data.drawdown), data.drawdown > 0 ? 'loss' : ''], ['Total Signals', totals.total],
    ].map(([label, value, outcome]) => {
      const card = node('article', undefined, 'panel analytics-card analytics-metric');
      if (outcome) card.dataset.outcome = outcome;
      card.append(node('h2', label), node('strong', value));
      return card;
    }));
    const donut = byId('outcome-donut');
    let cursor = 0;
    const stops = counts.flatMap((count, i) => {
      if (!count) return [];
      const end = cursor + count / totals.total * 100;
      const stop = colors[i] + ' ' + cursor + '% ' + end + '%';
      cursor = end;
      return [stop];
    });
    donut.style.background = stops.length ? 'conic-gradient(' + stops.join(',') + ')' : '';
    const center = node('div', undefined, 'donut-center');
    center.append(node('strong', totals.total), node('small', 'signals'));
    donut.replaceChildren(center);
    byId('outcome-legend').replaceChildren(...counts.map((count, i) => {
      const item = node('li');
      item.dataset.outcome = titleCase[i].toLowerCase();
      const dot = node('i');
      dot.style.background = colors[i];
      const share = totals.total ? percent(count / totals.total * 100) : 'N/A';
      item.title = titleCase[i] + ': ' + share;
      item.append(dot, node('span', titleCase[i]), node('strong', count));
      return item;
    }));
    plot('equity-curve', curve, 'equity');
    plot('drawdown-curve', curve, 'drawdown');
    const performance = groups => groups.map(([label, row]) => [label,
      formatR(row.net) + ' · ' + percent(row.rate) + ' · ' + row.total]);
    breakdown('session-performance', performance(sessions));
    breakdown('side-performance', performance(sides));
    breakdown('execution-performance', [
      ['Recorded WIN / LOSS', totals.wins + totals.losses],
      ['Verified execution', 'N/A'],
      ['Unverified execution', 'N/A'],
    ]);
    breakdown('streak-performance', [['Win streak', streaks[0] ?? 'N/A'], ['Loss streak', streaks[1] ?? 'N/A']]);
    const monthStart = date => Date.UTC(new Date(date).getUTCFullYear(), new Date(date).getUTCMonth(), 1);
    const earliest = period === 'all' ? signals.reduce((min, row) => Math.min(min, row.at), asOf) : asOf - Number(period) * day;
    current = { ...data, asOf, earliest: monthStart(earliest) };
    calendarMonth = monthStart(asOf);
    renderCalendar();
    byId('stats-note').textContent = totals.total ? '' : 'No published signals in this period.';
  }

  async function load() {
    activeRequest?.abort();
    const controller = new AbortController();
    activeRequest = controller;
    const view = byId('statistics-view');
    view.setAttribute('aria-busy', 'true');
    byId('stats-note').textContent = 'Loading published history…';
    try {
      const response = await fetch('/api/dashboard/statistics?period=' + period,
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
      if (!response.ok) throw new Error('History unavailable');
      const result = await response.json();
      if (!controller.signal.aborted) render(result);
    } catch {
      if (!controller.signal.aborted) {
        render({ signals: [], asOf: Date.now() });
        byId('realized-return').textContent = 'N/A';
        byId('outcome-donut').querySelector('strong').textContent = 'N/A';
        for (const number of view.querySelectorAll('.analytics-metric strong, .outcome-legend strong, .analytics-list dd')) {
          number.textContent = 'N/A';
        }
        byId('stats-note').textContent = 'Published history unavailable. Select a period to retry.';
      }
    } finally {
      if (!controller.signal.aborted) view.removeAttribute('aria-busy');
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      period = button.dataset.period;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      load();
    });
  }
  function shiftMonth(amount) {
    if (!current) return;
    const date = new Date(calendarMonth);
    calendarMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount, 1);
    renderCalendar();
  }
  byId('calendar-prev').onclick = () => shiftMonth(-1);
  byId('calendar-next').onclick = () => shiftMonth(1);
  load();
})();
