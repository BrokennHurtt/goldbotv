'use strict';
const FF = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
let cache = { at: 0, data: null };

function norm(e) {
  return {
    title: e.title || e.event || '',
    country: e.country || '',
    impact: e.impact || '',
    at: Date.parse(e.date || e.time),
    forecast: e.forecast || e.estimate || '',
    previous: e.previous || e.prev || ''
  };
}

async function fromFinnhub() {
  const key = process.env.FINNHUB_KEY || '';
  if (!key) throw new Error('no finnhub key');
  const d1 = new Date(Date.now() - 7200000).toISOString().slice(0, 10);
  const d2 = new Date(Date.now() + 172800000).toISOString().slice(0, 10);
  const r = await fetch('https://finnhub.io/api/v1/economic-calendar?from=' + d1 + '&to=' + d2 + '&token=' + key);
  if (!r.ok) throw new Error('fh ' + r.status);
  const j = await r.json();
  const arr = j.economicCalendar || [];
  return arr.filter(function (e) {
    const c = String(e.country || '').toUpperCase();
    return (c === 'US' || c === 'USD') && /high|medium/i.test(String(e.impact || ''));
  }).map(norm);
}

async function fromFF() {
  const r = await fetch(FF, { headers: { 'user-agent': 'Mozilla/5.0', 'accept': 'application/json' } });
  if (!r.ok) throw new Error('ff ' + r.status);
  const j = await r.json();
  return (Array.isArray(j) ? j : []).map(norm).filter(function (e) {
    const c = String(e.country || '').toUpperCase();
    return (c === 'USD' || c === 'ALL' || c === 'US') && /high|medium/i.test(String(e.impact || ''));
  });
}

async function get() {
  if (cache.data && Date.now() - cache.at < 1800000) return cache.data;
  const now = Date.now();
  let items = [];
  let note = '';
  try {
    items = await fromFinnhub();
  } catch (e1) {
    try {
      items = await fromFF();
    } catch (e2) {
      note = e1.message + ' | ' + e2.message;
    }
  }
  items = items.filter(function (e) {
    return isFinite(e.at) && e.at > now - 7200000 && e.at < now + 172800000;
  }).sort(function (a, b) { return a.at - b.at; }).slice(0, 8);
  const data = { items: items, note: note, at: now };
  cache = { at: now, data: data };
  return data;
}

module.exports = { get: get };
