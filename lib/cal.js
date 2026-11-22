'use strict';
const FF = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
let cache = { at: 0, data: null };

function impOf(v) {
  const s = String(v || '').toLowerCase();
  if (s === '2' || s === '3' || s === 'high') return 'high';
  if (s === '1' || s === 'medium') return 'medium';
  return 'low';
}

async function fromTV() {
  const from = new Date(Date.now() - 7200000).toISOString();
  const to = new Date(Date.now() + 172800000).toISOString();
  const u = 'https://economic-calendar.tradingview.com/events?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + '&countries=US';
  const r = await fetch(u, {
    headers: {
      'origin': 'https://www.tradingview.com',
      'referer': 'https://www.tradingview.com/',
      'user-agent': 'Mozilla/5.0',
      'accept': 'application/json'
    }
  });
  if (!r.ok) throw new Error('tv ' + r.status);
  const j = await r.json();
  const arr = j.result || j.data || (Array.isArray(j) ? j : []);
  return arr.map(function (e) {
    return {
      title: e.title || '',
      country: e.country || '',
      impact: impOf(e.importance),
      at: Date.parse(e.date),
      forecast: e.forecast || ''
    };
  }).filter(function (e) { return isFinite(e.at); });
}

async function fromFF() {
  const r = await fetch(FF, { headers: { 'user-agent': 'Mozilla/5.0', 'accept': 'application/json' } });
  if (!r.ok) throw new Error('ff ' + r.status);
  const j = await r.json();
  return (Array.isArray(j) ? j : []).map(function (e) {
    const c = String(e.country || '').toUpperCase();
    return {
      title: e.title || '',
      country: c,
      impact: impOf(e.impact),
      at: Date.parse(e.date),
      forecast: e.forecast || ''
    };
  }).filter(function (e) {
    return (e.country === 'USD' || e.country === 'ALL' || e.country === 'US') && isFinite(e.at);
  });
}

async function get() {
  if (cache.data && Date.now() - cache.at < 1800000) return cache.data;
  const now = Date.now();
  let items = [];
  const notes = [];
  try { items = await fromTV(); } catch (e1) { notes.push(e1.message); }
  if (!items.length) { try { items = await fromFF(); } catch (e2) { notes.push(e2.message); } }
  items = items.filter(function (e) { return e.at > now - 7200000 && e.at < now + 172800000; });
  const strong = items.filter(function (e) { return e.impact === 'high' || e.impact === 'medium'; });
  if (strong.length) items = strong;
  items = items.sort(function (a, b) { return a.at - b.at; }).slice(0, 8);
  const data = { items: items, note: notes.join(' | '), at: now };
  cache = { at: now, data: data };
  return data;
}

module.exports = { get: get };
