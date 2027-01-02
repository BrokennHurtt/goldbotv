'use strict';
const store = require('./store');
const { trackerSnapshot, validateTrackerCoverage, biquotePrice } = require('./market');
const { session, eligibleDuration } = require('./exness-xauusd-sessions');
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

function hit(r, candles, lo, hi, sl, tp1, now = Date.now()) {
  const d = deadlines(r);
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

    if (out.filled && ct < Math.floor(out.filledAt / span) * span) continue;

    const deadline = out.filled ? d.close : d.entry;
    const purpose = out.filled ? 'exit' : 'entry';
    const eligible = eligibleDuration(Math.max(ct, d.at), Math.min(end, deadline), purpose);
    if (!eligible) continue;

    if (r.tf === 'M1') {
      const partial = eligible < span;
      const opening = Number(c.o ?? c.open);
      // A reopening gap through a level does not verify execution at that level.
      const reopening = eligibleDuration(ct - span, ct, purpose) === 0;
      const jumpedLevel = reopening && Number.isFinite(opening) && (out.filled
        ? (isBuy ? opening < sl || opening > tp1 : opening > sl || opening < tp1)
        : (isBuy ? opening < lo : opening > hi));
      if (jumpedLevel) {
        out.ambiguous = true;
        return out;
      }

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

    if (r.tf === 'M1' && ((stop && target) || (fillBar && (stop || target)))) {
      out.ambiguous = true;
      return out;
    }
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

async function persistTrackedPatch(r, patch, provenance) {
  if (provenance) {
    const filledAt = Number(patch.filled_at || r.filled_at);
    return store.enqueueVerifiedEntryAlert(r.id, filledAt, entryText(r, filledAt), provenance,
      patch.status === 'open' ? null : { patch, message: closureText(r, patch) });
  }
  return store.enqueueClosureAlert(r.id, patch, closureText(r, patch));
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

const GRACE_SLOTS_MS = [0, 20000, 60000, 180000];
const attemptedSlots = new Map();

function roundedDeadline(r) {
  const d = deadlines(r);
  const deadline = r.status === 'open' || Number(r.filled_at) ? d.close : d.entry;
  return Math.ceil(deadline / 60000) * 60000;
}

function graceSlot(deadline, now) {
  return GRACE_SLOTS_MS.findLastIndex(offset => now >= deadline + offset);
}

function hasPinnedFill(r, snapshot) {
  const p = r.tracker_fill_provenance;
  return Number(r.filled_at) && p?.provider === snapshot.provider &&
    p.source_symbol === snapshot.sourceSymbol && p.price_basis === snapshot.priceBasis &&
    Number(p.verified_through) >= Number(r.filled_at);
}

function verifySnapshot(r, snapshot, now) {
  const d = deadlines(r), L = lv(r);
  const filledAt = Number(r.filled_at) || 0;
  const pinned = hasPinnedFill(r, snapshot);
  if (pinned && eligibleDuration(filledAt, filledAt + 60000, 'entry') !== 60000) {
    return { reason: 'Stored fill is outside a fully entry-eligible M1 candle' };
  }
  const candidate = { ...r, tf: 'M1' };
  const from = pinned ? filledAt : d.at;
  if (!pinned) {
    candidate.status = 'pending';
    candidate.filled_at = null;
  }
  const outcome = hit(candidate, snapshot.bars, L.lo, L.hi, L.sl, L.tp1, now);
  if (filledAt && !pinned && outcome.filledAt !== filledAt) {
    return { reason: 'Stored fill could not be independently verified' };
  }

  const fillEnd = outcome.filledAt ? Math.floor(outcome.filledAt / 60000) * 60000 + 60000 : 0;
  if (fillEnd && !pinned && !validateTrackerCoverage(snapshot.bars, from, fillEnd, 'entry').ok) {
    return { reason: 'Incomplete fill history' };
  }
  const provenance = !pinned && outcome.filledAt && !r.tracker_fill_provenance ? {
    provider: snapshot.provider, source_symbol: snapshot.sourceSymbol, price_basis: snapshot.priceBasis,
    verified_through: fillEnd
  } : null;
  const terminal = outcome.slHit || outcome.tpHit;
  const deadline = outcome.filled ? d.close : d.entry;
  const until = Math.min(now, Math.ceil(deadline / 60000) * 60000,
    terminal ? outcome.at + 60000 : Infinity);
  const coverage = validateTrackerCoverage(snapshot.bars, outcome.filled ? outcome.filledAt : from,
    until, outcome.filled ? 'exit' : 'entry', deadline);
  const reason = outcome.ambiguous ? 'Ambiguous M1 ordering' : !coverage.ok ? 'Incomplete price history' : null;
  if (reason) {
    const patch = provenance ? { status: 'open', filled_at: outcome.filledAt } : null;
    return { reason, coverage, patch, provenance };
  }
  const patch = resolve({ ...r, tf: 'M1' }, snapshot.bars, outcome);
  if (patch?.status === 'open' && !provenance && filledAt) {
    return { complete: true, coverage };
  }
  return { complete: true, coverage, patch: patch || (provenance ? { status: 'open', filled_at: outcome.filledAt } : null),
    provenance };
}

async function verifyWithProviders(r, getSnapshot, now) {
  let reason = 'Verification data unavailable';
  for (const provider of ['mt5', 'twelvedata']) {
    let snapshot;
    try {
      snapshot = await getSnapshot(provider);
    } catch (error) {
      diagnostics?.emit('m1_unavailable', { id: Number(r.id), provider, reason: diagnostics.errorKind(error) });
      continue;
    }
    const result = verifySnapshot(r, snapshot, now);
    diagnostics?.emit('m1_coverage', { id: Number(r.id), provider,
      receivedFirst: snapshot.bars[0]?.t, receivedLast: snapshot.bars.at(-1)?.t,
      missing: result.coverage?.missing, missingCount: result.coverage?.missingCount,
      complete: result.complete === true, reason: result.reason });
    if (result.patch || result.complete) return result;
    reason = result.reason || reason;
  }
  return { reason };
}

async function expireUnverified(r, reason) {
  const patch = { status: 'expired', closed_at: Date.now(), result_r: null, hit_price: null };
  const changed = await store.enqueueClosureAlert(r.id, patch, closureText(r, patch, reason));
  diagnostics?.emit('tracker_transition', { id: Number(r.id), status: patch.status, verified: false, reason, changed });
  return changed;
}

async function updateOpen() {
  if (trackerLocked) return { updated: 0, busy: true };
  trackerLocked = true;
  let updated = 0;
  try {
    const rows = await activeRows();
    const liveIds = new Set(rows.map(r => String(r.id)));
    for (const id of attemptedSlots.keys()) if (!liveIds.has(id)) attemptedSlots.delete(id);
    if (!rows.length) {
      lastVerifyAt = 0;
      return { updated: 0, idle: true };
    }

    const now = Date.now();
    const marketClosed = session(now).mode === 'closed';
    const schedule = rows.map(r => {
      const deadline = roundedDeadline(r);
      return { r, deadline, slot: graceSlot(deadline, now) };
    });
    const needsGraceCheck = ({ r, deadline, slot }) => slot >= 0 &&
      attemptedSlots.get(String(r.id)) !== deadline + ':' + slot;
    let triggered = false;
    if (!marketClosed && !schedule.some(needsGraceCheck) && now >= quoteNextAt) {
      try {
        const quote = await biquotePrice();
        triggered = rows.some(r => nearTrigger(r, quote));
        quoteFailures = 0;
        quoteNextAt = Date.now() + 5000;
      } catch (e) {
        quoteFailures++;
        const delay = quoteBackoff(e, quoteFailures);
        quoteNextAt = Date.now() + delay;
        console.warn('[tracker] Biquote backoff:', delay / 1000 + 's');
        diagnostics?.emit('quote_backoff', { provider: 'biquote', delay, failures: quoteFailures, reason: diagnostics.errorKind(e) });
      }
    }

    const periodic = now - lastVerifyAt >= PERIODIC_VERIFY_MS;
    const regular = !marketClosed && now - lastVerifyAt >= VERIFY_COOLDOWN_MS && (periodic || triggered);
    const due = schedule.filter(item => item.slot < 0 ? regular : needsGraceCheck(item));

    if (!due.length) return { updated: 0, monitoring: true };
    lastVerifyAt = now;

    const snapshots = new Map();
    function getSnapshot(provider) {
      if (!snapshots.has(provider)) {
        const from = Math.min(...due.map(({ r }) =>
          r.tracker_fill_provenance?.provider === provider && Number(r.filled_at)
            ? Number(r.filled_at) : deadlines(r).at));
        const until = Math.min(now, Math.max(...due.map(({ r }) => roundedDeadline(r))));
        snapshots.set(provider, trackerSnapshot(provider, from, Math.max(from, until)));
      }
      return snapshots.get(provider);
    }

    for (const { r, deadline, slot } of due) {
      try {
        const L = lv(r);
        const fill = Number(r.filled_at);
        const d = deadlines(r);
        const invalidFill = r.status === 'open' &&
          (!Number.isSafeInteger(fill) || fill < d.at || fill >= d.entry || fill > now);
        const invalid = ![L.lo, L.hi, L.sl, L.tp1].every(n => Number.isFinite(n) && n > 0) ||
          L.sl === L.tp1 || invalidFill;
        const result = invalid ? { reason: 'Invalid signal geometry or missing fill time' } :
          await verifyWithProviders(r, getSnapshot, now);
        let changed = false;
        if (result.patch) {
          changed = await persistTrackedPatch(r, result.patch, result.provenance);
          diagnostics?.emit('tracker_transition', { id: Number(r.id), status: result.patch.status,
            verified: true, filledAt: result.patch.filled_at, closedAt: result.patch.closed_at, changed });
          activeCacheAt = 0;
        } else if (slot === GRACE_SLOTS_MS.length - 1) {
          changed = await expireUnverified(r, result.reason || 'Outcome could not be verified');
          activeCacheAt = 0;
        }
        if (slot >= 0) attemptedSlots.set(String(r.id), deadline + ':' + slot);
        if (changed) updated++;
      } catch (error) {
        console.error('[tracker] update failed:', Number(r.id));
        diagnostics?.emit('tracker_update_failed', { id: Number(r.id), reason: diagnostics.errorKind(error) });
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
