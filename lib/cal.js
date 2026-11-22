'use strict';
const URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
let cache = { at: 0, data: null };

async function get() {
  if (cache.data && Date.now() - cache.at < 600000) return cache.data;
  const ctrl = new AbortController();
  const tid = setTimeout(function () { ctrl.abort(); }, 8000);
  let raw = null;
  try {
    const r = await fetch(URL, { signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error('http ' + r.status);
    raw = await r.json();
  } finally {
    clearTimeout(tid);
  }
  const now = Date.now();
  const items = (Array.isArray(raw) ? raw : []).map(function (e) {
    return {
      title: e.title || '',
      country: e.country || '',
      impact: e.impact || '',
      at: Date.parse(e.date),
      forecast: e.forecast || '',
      previous: e.previous || ''
    };
  }).filter(function (e) {
    if (!isFinite(e.at)) return false;
    if (e.country !== 'USD' && e.country !== 'ALL') return false;
    const imp = String(e.impact).toLowerCase();
    if (imp !== 'high' && imp !== 'medium') return false;
    return e.at > now - 7200000 && e.at < now + 172800000;
  }).sort(function (a, b) { return a.at - b.at; }).slice(0, 8);
  const data = { items: items, at: now };
  cache = { at: now, data: data };
  return data;
}

module.exports = { get: get };
