'use strict';
const store = require('./store');
const { getCandles } = require('./market');

function hit(r, c) {
  const v = String(r.verdict || '').toUpperCase();
  const isBuy = v === 'BUY' || v === 'BUY_LIMIT';
  const sl = Number(r.sl), tp1 = Number(r.tp1);
  const lo = Number(r.entry_low), hi = Number(r.entry_high);
  const out = { filled: false, slHit: false, tpHit: false };
  if (!(lo > 0) || !(hi > 0)) return out;
  if (isBuy) {
    if (c.l <= hi && c.h >= lo) out.filled = true;
    if (isFinite(sl) && c.l <= sl) out.slHit = true;
    if (isFinite(tp1) && c.h >= tp1) out.tpHit = true;
  } else {
    if (c.h >= lo && c.l <= hi) out.filled = true;
    if (isFinite(sl) && c.h >= sl) out.slHit = true;
    if (isFinite(tp1) && c.l <= tp1) out.tpHit = true;
  }
  return out;
}

function resolve(r, candles) {
  const v = String(r.verdict || '').toUpperCase();
  if (v === 'WAIT') return null;
  const at = Number(r.at);
  const vm = Number(r.valid_minutes) || 60;
  const deadline = at + vm * 60000;
  const path = candles.filter(function (c) { return c.t * 1000 >= at; });
  let status = String(r.status || 'pending');
  let filledAt = Number(r.filled_at) || (String(r.status) === 'open' ? at : null);

  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    const t = c.t * 1000;
    if (status === 'pending') {
      if (t > deadline) return { status: 'expired', closed_at: t };
      const h = hit(r, c);
      if (h.filled) { status = 'open'; filledAt = t; }
    }
    if (status === 'open') {
      const h = hit(r, c);
      if (h.slHit) return { status: 'loss', filled_at: filledAt, closed_at: t, result_r: -1 };
      if (h.tpHit) return { status: 'win', filled_at: filledAt, closed_at: t, result_r: 1.2 };
    }
  }
  if (status === 'open' && filledAt && !r.filled_at) return { status: 'open', filled_at: filledAt };
  if (status === 'pending' && Date.now() > deadline) return { status: 'expired', closed_at: Date.now() };
  return null;
}

async function updateOpen() {
  const since = Date.now() - 7 * 86400000;
  let rows;
  try { rows = await store.listSince(since); } catch (e) { return { updated: 0 }; }
  const open = (rows || []).filter(function (r) {
    const s = String(r.status || '');
    return s === 'pending' || s === 'open';
  });
  if (!open.length) return { updated: 0 };

  const groups = {};
  open.forEach(function (r) {
    const k = (r.symbol || 'XAUUSD') + '|' + (r.tf || 'M15');
    if (!groups[k]) groups[k] = [];
    groups[k].push(r);
  });

  let updated = 0;
  const keys = Object.keys(groups);
  for (let i = 0; i < keys.length; i++) {
    const parts = keys[i].split('|');
    let candles;
    try { candles = await getCandles(parts[0], parts[1], 500); } catch (e) { continue; }
    for (let j = 0; j < groups[keys[i]].length; j++) {
      const r = groups[keys[i]][j];
      const patch = resolve(r, candles);
      if (patch) {
        try { await store.updateSignal(r.id, patch); updated++; } catch (e) {}
      }
    }
  }
  return { updated: updated };
}

module.exports = { updateOpen: updateOpen };