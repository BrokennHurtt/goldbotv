'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const SRC = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';

let cache = { at: 0, data: null };
let failAt = 0;
const TTL = 21600000, BACKOFF = 1800000;

async function raw() {
  if (cache.data && Date.now() - cache.at < TTL) return cache.data;
  if (Date.now() - failAt < BACKOFF) {
    if (cache.data) return cache.data;
    throw new Error('calendar backoff');
  }
  let r;
  try {
    r = await fetch(SRC, { headers: { 'user-agent': UA, accept: 'application/json' } });
  } catch (e) {
    failAt = Date.now();
    if (cache.data) return cache.data;
    throw e;
  }
  if (!r.ok) {
    failAt = Date.now();
    if (cache.data) return cache.data;
    throw new Error('calendar ' + r.status);
  }
  const j = await r.json();
  const arr = Array.isArray(j) ? j : [];
  const norm = arr.map((e) => ({
    title: e.title || '',
    country: e.country || '',
    impact: String(e.impact || '').toLowerCase(),
    date: e.date,
    forecast: e.forecast || '',
    previous: e.previous || ''
  }));
  cache = { at: Date.now(), data: norm };
  failAt = 0;
  return norm;
}

function build(list) {
  const now = Date.now();
  const usd = list
    .filter((e) => e.country === 'USD')
    .map((e) => ({ title: e.title, impact: e.impact, forecast: e.forecast, previous: e.previous, ts: Date.parse(e.date) }))
    .filter((e) => isFinite(e.ts))
    .sort((a, b) => a.ts - b.ts);

  const upcoming = usd.filter((e) => e.ts > now - 45 * 60000 && e.ts < now + 48 * 3600 * 1000).slice(0, 10);
  const high = usd.find((e) => e.impact === 'high' && e.ts > now - 120000 && e.ts < now + 1800000);
  const med = usd.find((e) => e.impact === 'medium' && e.ts > now - 120000 && e.ts < now + 1800000);

  let level = 'good';
  let label = 'GOOD TIME TO TRADE';
  let note = 'no high impact USD within 30 min';

  if (high) {
    level = 'bad';
    label = 'CAUTION - HIGH IMPACT';
    note = high.title + ' in ' + Math.max(0, Math.round((high.ts - now) / 60000)) + 'm';
  } else if (med) {
    level = 'warn';
    label = 'MEDIUM IMPACT AHEAD';
    note = med.title + ' in ' + Math.max(0, Math.round((med.ts - now) / 60000)) + 'm';
  }

  return { level: level, label: label, note: note, events: upcoming };
}

async function getNews() {
  return build(await raw());
}

module.exports = { getNews };


