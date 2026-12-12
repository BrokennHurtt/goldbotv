'use strict';
const store = require('./store');
const { getCandles } = require('./market');

function lv(r) {
  const p = r.pending || {};
  const side = String(p.side || '').toUpperCase();
  const v = String(r.verdict || '').toUpperCase();
  const isBuy = side ? side.indexOf('BUY') === 0 : v.indexOf('BUY') === 0;
  const a = Number(p.entry_low) || Number(r.entry_low) || 0;
  const b = Number(p.entry_high) || Number(r.entry_high) || 0;
  return {
    isBuy: isBuy,
    lo: Math.min(a, b),
    hi: Math.max(a, b),
    sl: Number(p.stop_loss) || Number(r.sl) || 0,
    tp1: Number(p.tp1) || Number(r.tp1) || 0,
    tp2: Number(p.tp2) || Number(r.tp2) || 0,
    rr: Number(p.rr_tp1) || Number(r.rr_tp1) || 1
  };
}
function hit(r, candles, lo, hi, sl, tp1, tp2) {
  const out = { filled: false, filledAt: 0, slHit: false, tpHit: false, at: 0 };
if (!(lo > 0 && hi > 0 && sl > 0 && tp1 > 0)) return out;
  const isBuy = Number(sl) < Number(tp1);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const cl = Number(c.l != null ? c.l : c.low);
    const ch = Number(c.h != null ? c.h : c.high);
    const ct = (Number(c.t) || Number(c.time)) * 1000;
    if (!out.filled) {
      if (cl <= hi && ch >= lo) { out.filled = true; out.filledAt = ct; }
      else continue;
    }
    if (isBuy) {
      if (cl <= sl) { out.slHit = true; out.at = ct; return out; }
      if (ch >= tp1) { out.tpHit = true; out.at = ct; return out; }
    } else {
      if (ch >= sl) { out.slHit = true; out.at = ct; return out; }
      if (cl <= tp1) { out.tpHit = true; out.at = ct; return out; }
    }
  }
  return out;
}

function resolve(r, candles) {
  const v = String(r.verdict || '').toUpperCase();
  const hasPend = !!(r.pending && r.pending.side);
  if (v === 'WAIT' && !hasPend) return null;
  const at = Number(r.at) || Date.now();
  if (Date.now() - at > 7 * 86400000) return { status: 'expired', closed_at: Date.now() };
  const L = lv(r);
  const st = String(r.status || '');
  const vm = Number(r.valid_minutes) || Number(r.pending && r.pending.valid_minutes) || 240;
  const deadline = Number(r.valid_until) || Number(r.pending && r.pending.valid_until) || (at + vm * 60000);
  let status = st || 'pending';
  let filledAt = Number(r.filled_at) || 0;
  let t = 0;
  if (candles && candles.length) {
    const _since = Number(r.at) || 0;
    const _path = candles.filter(function (c) { return ((Number(c.t) || Number(c.time)) * 1000) >= _since; });
    const h = hit(r, _path, L.lo, L.hi, L.sl, L.tp1, L.tp2);
    if (h.filled) { status = 'open'; filledAt = h.filledAt; t = h.at; }
    if (status === 'open') {
      if (h.slHit) return { status: 'loss', filled_at: filledAt, closed_at: t, result_r: -1, hit_price: L.sl };
      if (h.tpHit) return { status: 'win', filled_at: filledAt, closed_at: t, result_r: (L.rr || 1), hit_price: L.tp1 };
    }
  }
  if (status === 'open' && filledAt && !r.filled_at) return { status: 'open', filled_at: filledAt };
  if (status === 'pending' && Date.now() > deadline) return { status: 'expired', closed_at: Date.now() };
    if (status === 'open' && Date.now() > deadline + 86400000) return { status: 'expired' };
  return null;
}

async function sendTg(text) {
  const t = process.env.BOT_TOKEN || '', c = process.env.ADMIN_CHAT_ID || '';
  if (!t || !c) return;
  try {
    await fetch('https://api.telegram.org/bot' + t + '/sendMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: c, text: text })
    });
  } catch (e) {}
}

async function updateOpen() {
  const since = Date.now() - 60 * 86400000;
  let rows;
  try { rows = await store.listSince(since); } catch (e) { return { updated: 0 }; }
  const open = (rows || []).filter(function (r) {
    const s = String(r.status || '');
    return (s === 'pending' || s === 'open') && (!r.src || String(r.src) === 'scan');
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

module.exports = { updateOpen: updateOpen, resolve: resolve, hit: hit };
