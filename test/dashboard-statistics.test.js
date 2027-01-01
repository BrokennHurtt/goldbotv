'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Writable } = require('node:stream');
const { analytics, session, formatR } = require('../public/goldbot-statistics');
const { createDashboard } = require('../lib/dashboard-ui');

const start = Date.UTC(2026, 11, 28);
const hour = 3600000;
const rows = [
  { id: 1, at: start + hour, side: 'BUY', status: 'loss', resultR: -1, closedAt: start + 4 * hour },
  { id: 2, at: start + 8 * hour, side: 'SELL', status: 'win', resultR: 1.2, closedAt: start + 9 * hour },
  { id: 3, at: start + 13 * hour, side: 'BUY', status: 'win', resultR: 1.2, closedAt: start + 14 * hour },
  { id: 4, at: start + 15 * hour, side: 'SELL', status: 'loss', resultR: -1, closedAt: start + 25 * hour },
  { id: 5, at: start + 16 * hour, side: 'BUY', status: 'expired', resultR: null, closedAt: start + 18 * hour },
];

test('published outcomes, realized equity, drawdown, calendar, sessions and streaks use persisted values', () => {
  const result = analytics([...rows].reverse());
  assert.deepEqual(result.counts, [2, 2, 1, 0, 0]);
  assert.equal(result.totals.rate, 50);
  assert.equal(formatR(result.totals.net), '+0.40 R');
  assert.equal(result.factor, 1.2);
  assert.equal(result.drawdown, 1);
  assert.deepEqual(result.streaks, [2, 1]);
  assert.deepEqual(result.sessions.map(([name, value]) => [name, value.total]), [['Asia', 1], ['London', 1], ['New York', 3]]);
  assert.deepEqual(result.sides.map(([name, value]) => [name, value.wins, value.losses]), [['BUY', 1, 1], ['SELL', 1, 1]]);
  assert.equal(result.daily.get('2026-12-29').r, -1);
  assert.equal(result.curve.length, 5);
  assert.equal(session(start + 8 * hour - 1), 'Asia');
  assert.equal(session(start + 13 * hour - 1), 'London');
});

test('missing evidence and equal closure timestamps do not fabricate returns or streak order', () => {
  assert.equal(analytics([]).totals.net, null);
  assert.equal(analytics([rows[1]]).factor, null);
  const missing = analytics([{ ...rows[0], resultR: null }, { ...rows[1], closedAt: null }]);
  assert.equal(missing.totals.net, null);
  assert.equal(missing.calendarAvailable, false);
  assert.equal(missing.drawdown, null);
  assert.deepEqual(missing.streaks, [null, null]);
  const simultaneous = analytics([rows[0], { ...rows[1], closedAt: rows[0].closedAt }]);
  assert.deepEqual(simultaneous.streaks, [null, null]);
  assert.equal(simultaneous.curve.length, 2);
});

test('analytics endpoint loads the four ranges, caches, strips fields and excludes unpublished records', async () => {
  const now = start + hour;
  const calls = [];
  const route = createDashboard({ now: () => now, listAnalytics: async (since, until) => {
    calls.push([since, until]);
    return [
      { id: 1, at: start, src: 'scan', sent: true, symbol: 'XAUUSD', verdict: 'BUY', status: 'win', result_r: 1.2, private: 'secret' },
      { id: 2, at: start, src: 'ob-shadow', sent: true, symbol: 'XAUUSD', verdict: 'BUY', status: 'win' },
      { id: 3, at: start, src: 'scan', sent: false, symbol: 'XAUUSD', verdict: 'BUY', status: 'win' },
    ];
  } });
  async function request(period, method = 'GET') {
    const url = new URL('http://localhost/api/dashboard/statistics?period=' + period);
    let buffer = '', status;
    const res = new Writable({ write(chunk, _, done) { buffer += chunk; done(); } });
    res.writeHead = code => { status = code; };
    res.setHeader = () => {};
    await route({ method, url: url.pathname + url.search, socket: {} }, res, url);
    return { status, data: buffer ? JSON.parse(buffer) : null };
  }
  for (const range of ['7', '30', '90', 'all', 'all']) {
    const response = await request(range);
    assert.equal(response.status, 200);
    assert.equal(response.data.period, range);
    assert.equal(response.data.signals.length, 1);
    assert.deepEqual(Object.keys(response.data.signals[0]), ['id','at','side','status','filledAt','closedAt','resultR']);
  }
  assert.deepEqual(calls, [7, 30, 90, 0].map(days => [days ? now - days * 86400000 : 0, now]));
  assert.equal((await request('invalid')).status, 400);
  assert.equal((await request('30', 'POST')).status, 405);
});

test('published analytics paginates with a bounded descending ID cursor and a narrow projection', async t => {
  const modulePath = require.resolve('../lib/store');
  const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_KEY };
  process.env.SUPABASE_URL = 'https://db.example.test';
  process.env.SUPABASE_KEY = 'local-test';
  delete require.cache[modulePath];
  t.after(() => {
    delete require.cache[modulePath];
    for (const [name, value] of [['SUPABASE_URL', saved.url], ['SUPABASE_KEY', saved.key]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    requests.push(url);
    assert.equal(options.method, 'GET');
    return Response.json(requests.length === 1
      ? Array.from({ length: 1000 }, (_, index) => ({ id: 1001 - index }))
      : [{ id: 1 }]);
  });
  const records = await require('../lib/store').listPublishedAnalytics(0, start);
  assert.equal(records.length, 1001);
  const [first, second] = requests.map(url => url.searchParams);
  assert.equal(first.get('order'), 'id.desc');
  assert.equal(first.get('src'), 'eq.scan');
  assert.equal(first.get('sent'), 'eq.true');
  assert.equal(first.get('symbol'), 'eq.XAUUSD');
  assert.equal(first.get('select').includes('*'), false);
  assert.equal(second.get('id'), 'lt.2');
});
