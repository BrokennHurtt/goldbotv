'use strict';
const store = require('./store');
const { trackerCandles, validateTrackerCoverage, biquotePrice } = require('./market');
const diagnostics = typeof process !== 'undefined' && process.env.GOLDBOT_DIAGNOSTICS === '1'
  ? require('./diagnostics') : null;

const DAY = 86400000;
const TF_MS = {
  M1: 60000, M5: 300000, M15: 900000,
  M30: 1800000, H1: 3600000,
  H4: 14400000, D1: DAY,
  scalp: 300000, intraday: 900000, swing: 3600000
};

function lv(r) {
  const p = r.pending || {};
  const a = Number(p.entry_low) || Number(r.entry_low) || 0;
  const b = Number(p.entry_high) || Number(r.entry_high) || 0;
  const sl = Number(p.stop_loss) || Number(r.sl) || 0;
  const tp1 = Number(p.tp1) || Number(r.tp1) || 0;
  const mid = (a + b) / 2;
  const risk = Math.abs(mid - sl);
  const rr = Number(p.rr_tp1) || Number(r.rr_tp1) ||
    (risk > 0 ? Math.abs(tp1 - mid) / risk : 1);
  return {
    lo: Math.min(a, b), hi: Math.max(a, b),
    sl: sl, tp1: tp1, rr: rr
  };
}

function deadlines(r) {
  const p = r.pending || {};
  const at = Number(r.at) || Date.now();
  const vm = Number(r.valid_minutes) ||
    Number(p.valid_minutes) || 120;
  const entry = Number(r.valid_until) ||
    Number(p.valid_until) || at + vm * 60000;
  return {
    at: at,
    entry: Math.min(entry, at + 7 * DAY),
    close: Math.min(entry + DAY, at + 7 * DAY)
  };
}

function hit(r, candles, lo, hi, sl, tp1) {
  const d = deadlines(r);
  const now = Date.now();
  const span = TF_MS[r.tf || 'M15'] || 900000;
  const filledAt = Number(r.filled_at) || 0;
  const out = {
    filled: r.status === 'open' || filledAt > 0,
    filledAt: filledAt,
    slHit: false, tpHit: false, ambiguous: false, at: 0
  };

  if (!(lo > 0 && hi > 0 && sl > 0 && tp1 > 0)) return out;
  const isBuy = sl < tp1;
  const bars = (candles || []).slice().sort(function(a, b) {
    return Number(a.t || a.time) - Number(b.t || b.time);
  });

  for (const c of bars) {
    const ct = Number(c.t || c.time) * 1000;
    const end = ct + span;
    const cl = Number(c.l != null ? c.l : c.low);
    const ch = Number(c.h != null ? c.h : c.high);

    if (!Number.isFinite(ct) || !Number.isFinite(cl) ||
        !Number.isFinite(ch) || ch < cl) continue;
    if (end <= d.at || end > now || ct >= d.close) continue;

    if (r.tf === 'M1') {
      const deadline = out.filled ? d.close : d.entry;
      if (ct >= deadline) continue;

      const partial = ct < d.at || end > deadline;

      if (partial) {
        const touched = out.filled
          ? (isBuy ? cl <= sl || ch >= tp1
                   : ch >= sl || cl <= tp1)
          : cl <= hi && ch >= lo;

        if (touched) {
          out.ambiguous = true;
          return out;
        }

        continue;
      }
    }

    if (ct < d.at || end > d.close) continue;

    let fillBar = false;

    if (!out.filled) {
      if (end > d.entry) continue;
      if (!(cl <= hi && ch >= lo)) continue;
      out.filled = true;
      out.filledAt = ct;
      fillBar = true;
    } else {
      if (ct < out.filledAt) continue;
      fillBar = ct === out.filledAt;
    }

    const stop = isBuy ? cl <= sl : ch >= sl;
    const target = isBuy ? ch >= tp1 : cl <= tp1;

    if (stop) {
      out.slHit = true;
      out.at = ct;
      return out;
    }
    if (target && !fillBar) {
      out.tpHit = true;
      out.at = ct;
      return out;
    }
  }
  return out;
}

function resolve(r, candles, observed) {
  const st = String(r.status || 'pending');
  if (st !== 'pending' && st !== 'open') return null;
  if (String(r.verdict).toUpperCase() === 'WAIT' &&
      !(r.pending && r.pending.side)) return null;

  const d = deadlines(r);
  const L = lv(r);
  const h = observed || hit(r, candles, L.lo, L.hi, L.sl, L.tp1);
  const now = Date.now();

  if (h.ambiguous) {
    console.warn('[tracker] Ambiguous partial candle:', r.id);
    return null;
  }

  if (h.slHit || h.tpHit) {
    const patch = {
      status: h.slHit ? 'loss' : 'win',
      closed_at: h.at,
      result_r: h.slHit ? -1 : L.rr,
      hit_price: h.slHit ? L.sl : L.tp1
    };
    if (h.filledAt) patch.filled_at = h.filledAt;
    return patch;
  }

  const expiryAt = h.filled ? d.close : d.entry;
  const expiryCheckAt = r.tf === 'M1'
    ? Math.ceil(expiryAt / 60000) * 60000
    : expiryAt;

  if (now >= expiryCheckAt) {
    const patch = { status: 'expired', closed_at: now };
    if (h.filledAt) patch.filled_at = h.filledAt;
    return patch;
  }

  if (h.filled && h.filledAt && !r.filled_at) {
    return { status: 'open', filled_at: h.filledAt };
  }
  return null;
}

async function sendTg(text) {
  const t = process.env.BOT_TOKEN || '';
  const c = process.env.ADMIN_CHAT_ID || '';
  if (!t || !c) return;
  try {
    const res = await fetch(
      'https://api.telegram.org/bot' + t + '/sendMessage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: c, text: text }),
        signal: AbortSignal.timeout(10000)
      });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch (e) {
    console.error('[tracker] closure alert failed:', e.message);
  }
}

function signalLabels(r) {
  if (r.src && r.src !== 'scan') return [];
  const tagged = /^(GOLDBOT V3|FVG-06) \| (.+)$/.exec(r.level_name || '');
  const level = tagged ? tagged[2] : r.level_name;
  if (!tagged && (r.src !== 'scan' || r.engine !== 'engine' ||
      (level !== 'MSS research' && level !== 'BPR research'))) return [];
  const setup = level === 'MSS research' ? 'MSS + FVG' : level === 'BPR research' ? 'BPR' :
    /^(bull|bear) FVG$/.test(level || '') ? 'FVG-06' : null;
  if (!setup) return [];
  const strategy = tagged?.[1] || (setup !== 'FVG-06' && r.src === 'scan' && r.engine === 'engine' ? 'GOLDBOT V3' : null);
  return [...(strategy ? ['Strategy: ' + strategy] : []), 'Setup: ' + setup];
}

function entryText(r, filledAt) {
  const L = lv(r);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Phnom_Penh', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23'
  }).format(filledAt);
  return [
    'ENTRY HIT',
    'Signal #' + r.id + ' · ' + (r.symbol || 'XAUUSD') + ' ' + r.verdict,
    ...signalLabels(r),
    'Tracked entry candle: ' + time + ' UTC+7',
    'Entry zone: ' + L.lo + ' - ' + L.hi,
    'SL: ' + L.sl + ' | TP1: ' + L.tp1,
    'Bot-tracked entry only. No broker order was verified.'
  ].join('\n');
}

async function persistTrackedPatch(r, patch, reason) {
  if (r.status === 'pending' && !Number(r.filled_at) && Number(patch.filled_at) > 0) {
    return store.enqueueEntryAlert(r.id, patch.filled_at, entryText(r, patch.filled_at),
      patch.status === 'open' ? null : { patch, message: closureText(r, patch, reason) });
  }
  if (patch.status === 'open') {
    await store.updateSignal(r.id, patch);
    return true;
  }
  return store.enqueueClosureAlert(r.id, patch, closureText(r, patch, reason));
}

function closureText(r, patch, reason) {
  const L = lv(r);
  const filled = patch.filled_at || r.filled_at || r.status === 'open';
  const title = patch.status === 'win' ? 'WIN — TP1 HIT' :
    patch.status === 'loss' ? 'LOSS — SL HIT' :
    reason ? 'EXPIRED — UNVERIFIED' :
    filled ? 'EXPIRED — OPEN TIMEOUT' : 'EXPIRED — NO ENTRY';
  const minutes = Math.max(0, Math.round(
    (patch.closed_at - Number(r.at)) / 60000));
  return [
    title,
    'Signal #' + r.id,
    (r.symbol || 'XAUUSD') + ' ' + r.verdict,
    ...signalLabels(r),
    'Entry: ' + L.lo + ' - ' + L.hi,
    'SL: ' + L.sl + ' | TP1: ' + L.tp1,
    patch.result_r != null ? 'Result: ' + patch.result_r.toFixed(2) + 'R' : '',
    reason ? 'Reason: ' + reason : '',
    'Duration: ' + minutes + ' min'
  ].filter(Boolean).join('\n');
}

let trackerLocked = false;
let activeCache = [];
let activeCacheAt = 0;
let lastVerifyAt = 0;
let quoteNextAt = 0;
let quoteFailures = 0;

function quoteBackoff(error, failures) {
  const rateLimited =
    String(error.message || error).includes('429');

  const base = rateLimited ? 60000 : 30000;

  return Math.min(
    300000,
    base * Math.pow(2, Math.min(failures - 1, 4))
  );
}

const DB_REFRESH_MS = 30000;
const VERIFY_COOLDOWN_MS = 60000;
const PERIODIC_VERIFY_MS = 300000;
const TRIGGER_BUFFER = 3;

function nearTrigger(r, q) {
  const L = lv(r);
  const isBuy = L.sl < L.tp1;
  const price = isBuy ? q.bid : q.ask;

  if (r.status === 'pending') {
    return q.bid <= L.hi + TRIGGER_BUFFER &&
           q.ask >= L.lo - TRIGGER_BUFFER;
  }

  return isBuy
    ? price <= L.sl + TRIGGER_BUFFER ||
      price >= L.tp1 - TRIGGER_BUFFER
    : price >= L.sl - TRIGGER_BUFFER ||
      price <= L.tp1 + TRIGGER_BUFFER;
}

async function activeRows() {
  if (Date.now() - activeCacheAt >= DB_REFRESH_MS) {
    const rows = await store.listActiveSignals();

    activeCache = (rows || []).filter(r =>
      ['pending', 'open'].includes(r.status) &&
      (!r.src || r.src === 'scan') &&
      (r.symbol || 'XAUUSD') === 'XAUUSD'
    );

    activeCacheAt = Date.now();
  }

  return activeCache;
}

function expiryDue(r) {
  const d = deadlines(r);
  const deadline = r.status === 'open' || Number(r.filled_at)
    ? d.close : d.entry;
  return Date.now() >= Math.ceil(deadline / 60000) * 60000;
}

async function expireUnverified(r, reason) {
  if (!expiryDue(r)) return false;

  const patch = {
    status: 'expired',
    closed_at: Date.now(),
    result_r: null,
    hit_price: null
  };

  const closed = await store.enqueueClosureAlert(
    r.id, patch, closureText(r, patch, reason)
  );
  diagnostics?.emit('tracker_transition', { id: Number(r.id), status: patch.status, verified: false, reason, changed: closed });

  activeCache = activeCache.filter(x =>
    String(x.id) !== String(r.id)
  );
  activeCacheAt = 0;

  return closed;
}

async function expireRows(rows, reason) {
  let count = 0;

  for (const r of rows) {
    try {
      if (await expireUnverified(r, reason)) count++;
    } catch (e) {
      console.error('[tracker] Expiry failed:', Number(r.id));
    }
  }

  return count;
}

async function updateOpen() {
  if (trackerLocked) return { updated: 0, busy: true };
  trackerLocked = true;
  let updated = 0;
  try {
    const marketTime = new Date();
    const dow = marketTime.getUTCDay();
    const hour = marketTime.getUTCHours();

    const rows = await activeRows();

    if (dow === 6 || (dow === 0 && hour < 22)) {
      updated += await expireRows(rows, 'Market closed');
      return { updated: updated, marketClosed: true };
    }

    if (!rows.length) {
      lastVerifyAt = 0;
      return { updated: 0, idle: true };
    }

    const now = Date.now();
    let triggered = false;

    if (now >= quoteNextAt) {
      try {
        const quote = await biquotePrice();
        triggered = rows.some(r => nearTrigger(r, quote));
        quoteFailures = 0;
        quoteNextAt = Date.now() + 5000;
      } catch (e) {
        quoteFailures++;
        const delay = quoteBackoff(e, quoteFailures);
        quoteNextAt = Date.now() + delay;

        console.warn(
          '[tracker] Biquote backoff:',
          delay / 1000 + 's'
        );
        if (diagnostics) diagnostics.emit('quote_backoff', { provider: 'biquote', delay, failures: quoteFailures, reason: diagnostics.errorKind(e) });
      }
    }

    const periodic = now - lastVerifyAt >= PERIODIC_VERIFY_MS;
    const due = rows.some(expiryDue);

    if (now - lastVerifyAt < VERIFY_COOLDOWN_MS ||
        (!triggered && !periodic && !due)) {
      return { updated: 0, monitoring: true };
    }

    lastVerifyAt = now;

    const groups = {};
    for (const r of rows || []) {
      if (!['pending', 'open'].includes(r.status)) continue;
      if (r.src && r.src !== 'scan') continue;
      const tf = { intraday: 'M15', scalp: 'M5', swing: 'H1' }[r.tf] || r.tf || 'M15';
      const key = (r.symbol || 'XAUUSD') + '|' + tf;
      (groups[key] ||= []).push(r);
    }

    for (const key of Object.keys(groups)) {
      const parts = key.split('|');
      let candles;
      try {
        if (parts[0] !== 'XAUUSD') continue;
        const oldest = Math.min(
          ...groups[key].map(r =>
            Number(r.filled_at) || deadlines(r).at
          )
        );

        const required = Math.ceil(
          (Date.now() - oldest) / 60000
        ) + 5;

        const limit = Math.min(
          5000, Math.max(1800, required)
        );

        candles = await trackerCandles(limit);
      } catch (e) {
        console.error('[tracker] Verification data unavailable');
        if (diagnostics) diagnostics.emit('m1_unavailable', { provider: 'twelvedata', reason: diagnostics.errorKind(e) });
        updated += await expireRows(
          groups[key], 'Verification data unavailable'
        );
        continue;
      }
      for (const r of groups[key]) {
        try {
          const d = deadlines(r);
          const filledAt = Number(r.filled_at) || 0;

          if (r.status === 'open' && !filledAt) {
            console.warn('[tracker] Missing fill time:', r.id);
            if (await expireUnverified(r, 'Missing fill time')) updated++;
            continue;
          }

          const trackingRow = { ...r, tf: 'M1' };
          const levels = lv(trackingRow);
          if (![levels.lo, levels.hi, levels.sl, levels.tp1].every(n => Number.isFinite(n) && n > 0) ||
              levels.sl === levels.tp1) {
            if (await expireUnverified(r, 'Invalid signal geometry')) updated++;
            continue;
          }
          const outcome = hit(trackingRow, candles, levels.lo, levels.hi, levels.sl, levels.tp1);
          const terminal = outcome.slHit || outcome.tpHit;
          const from = filledAt || d.at;
          const deadline = r.status === 'open' || filledAt
            ? d.close : d.entry;
          const until = Math.min(
            Date.now(),
            Math.ceil(deadline / 60000) * 60000,
            !filledAt && outcome.filledAt ? outcome.filledAt + 60000 :
              terminal ? outcome.at + 60000 : Infinity
          );

          const coverage = validateTrackerCoverage(
            candles, from, until
          );
          diagnostics?.emit('m1_coverage', { id: Number(r.id), provider: 'twelvedata', from, until,
            receivedFirst: candles[0]?.t, receivedLast: candles.at(-1)?.t,
            missing: coverage.missing, missingCount: coverage.missingCount, complete: coverage.ok });

          if (!coverage.ok) {
            console.warn('[tracker] Coverage blocked:', r.id, coverage.reason);
            if (await expireUnverified(r, 'Incomplete price history')) updated++;
            continue;
          }

          if (outcome.filled && !filledAt) {
            const closeUntil = Math.min(
              Date.now(),
              Math.ceil(d.close / 60000) * 60000,
              terminal ? outcome.at + 60000 : Infinity
            );

            const openCoverage = validateTrackerCoverage(
              candles, outcome.filledAt, closeUntil
            );

            if (!openCoverage.ok) {
              console.warn(
                '[tracker] Open coverage blocked:',
                r.id, openCoverage.reason
              );
              const openRow = {
                ...r,
                status: 'open',
                filled_at: outcome.filledAt
              };
              const patch = expiryDue(openRow)
                ? { status: 'expired', filled_at: outcome.filledAt, closed_at: Date.now(), result_r: null, hit_price: null }
                : { status: 'open', filled_at: outcome.filledAt };
              const changed = await persistTrackedPatch(r, patch, 'Incomplete open history');
              if (changed) updated++;
              diagnostics?.emit('tracker_transition', { id: Number(r.id), status: patch.status, filledAt: patch.filled_at,
                verified: false, missing: openCoverage.missing, missingCount: openCoverage.missingCount, changed });
              activeCacheAt = 0;
              continue;
            }
          }

          const patch = resolve(trackingRow, candles, outcome);
          if (!patch) {
            if (await expireUnverified(r, 'Outcome could not be verified')) updated++;
            continue;
          }
          const changed = await persistTrackedPatch(r, patch);
          diagnostics?.emit('tracker_transition', { id: Number(r.id), status: patch.status, verified: true,
            filledAt: patch.filled_at, closedAt: patch.closed_at, changed });

          activeCache = activeCache.filter(x =>
            String(x.id) !== String(r.id)
          );
          activeCacheAt = 0;

          if (changed) updated++;
        } catch (e) {
          console.error('[tracker] update failed:', Number(r.id));
        }
      }
    }
    return { updated: updated };
  } catch (e) {
    console.error('[tracker] update unavailable');
    return { updated: updated };
  } finally {
    trackerLocked = false;
  }
}

module.exports = { updateOpen, resolve, hit };
