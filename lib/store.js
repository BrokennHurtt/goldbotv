'use strict';
const fs = require('fs');
const path = require('path');

const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || '';
const FILE = path.join(__dirname, '..', 'data', 'signals.json');

function useSupabase() {
  if (Boolean(SB_URL) !== Boolean(SB_KEY)) {
    throw new Error('Incomplete Supabase configuration');
  }
  return Boolean(SB_URL && SB_KEY);
}

function readLocal() {
  try {
    const v = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(v) ? v : (v ? [v] : []);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function writeLocal(rows) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(rows));
}

async function sbReq(p, method, body, prefer, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const tid = setTimeout(function () {
    ctrl.abort();
  }, timeoutMs);

  try {
    const r = await fetch(SB_URL + '/rest/v1/' + p, {
      method: method,
      headers: {
        apikey: SB_KEY,
        Authorization: 'Bearer ' + SB_KEY,
        'Content-Type': 'application/json',
        Prefer: prefer || 'return=minimal'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });

    if (!r.ok) {
      throw Object.assign(new Error('Supabase ' + method + ' HTTP ' + r.status), { status: r.status });
    }

    const t = await r.text();
    return t ? JSON.parse(t) : [];
  } finally {
    clearTimeout(tid);
  }
}

async function insertSignal(row, returnId) {
  if (useSupabase()) {
    if (returnId) {
      const saved = await sbReq('signals?select=id', 'POST', row, 'return=representation');
      if (!saved || !saved[0] || saved[0].id == null) {
        throw new Error('Signal ID missing after insert');
      }
      return saved[0].id;
    }
    await sbReq('signals', 'POST', row);
    return 'supabase';
  }

  const rows = readLocal();
  row.id = rows.reduce(function (max, r) {
    return Math.max(max, Number(r.id) || 0);
  }, 0) + 1;

  rows.push(row);
  writeLocal(rows);
  return returnId ? row.id : 'json';
}

async function listSince(since) {
  if (useSupabase()) {
    return await sbReq(
      'signals?select=*&at=gte.' + since +
      '&order=at.desc&limit=1000',
      'GET'
    );
  }

  return readLocal().filter(function (r) {
    return Number(r.at) >= since;
  });
}

// Public analytics reads only fields used by the published-history projection.
async function listPublishedAnalytics(since, until) {
  if (!useSupabase()) return readLocal().filter(row => row.at >= since && row.at <= until);
  const rows = [];
  let lastId = null;
  for (let page = 0; page < 20; page++) {
    const cursor = lastId === null ? '' : '&id=lt.' + lastId;
    const batch = await sbReq('signals?select=id,at,src,sent,symbol,verdict,status,filled_at,closed_at,result_r' +
      '&src=eq.scan&sent=eq.true&symbol=eq.XAUUSD&at=gte.' + since + '&at=lte.' + until +
      '&order=id.desc&limit=1000' + cursor, 'GET');
    rows.push(...batch);
    if (batch.length < 1000) return rows;
    const nextId = Number(batch.at(-1).id);
    if (!Number.isSafeInteger(nextId) || nextId <= 0 || (lastId !== null && nextId >= lastId)) {
      throw new Error('Invalid analytics cursor');
    }
    lastId = nextId;
  }
  throw new Error('Analytics exceeds the supported history volume');
}

async function updateSignal(id, patch) {
  if (useSupabase()) {
    const saved = await sbReq(
      'signals?id=eq.' + encodeURIComponent(id) + '&select=id',
      'PATCH',
      patch,
      'return=representation'
    );
    if (!Array.isArray(saved) ||
        saved.length !== 1 ||
        String(saved[0].id) !== String(id)) {
      throw new Error('Signal update not confirmed: ' + id);
    }
    return 'supabase';
  }

  const rows = readLocal();
  const row = rows.find(function (r) {
    return String(r.id) === String(id);
  });

  if (!row) {
    throw new Error('Signal not found: ' + id);
  }

  Object.assign(row, patch);
  writeLocal(rows);
  return 'json';
}

async function listActiveSignals() {
  if (useSupabase()) {
    return await sbReq(
      'signals?select=*&status=in.(pending,open)' +
      '&or=(src.eq.scan,src.is.null)' +
      '&order=at.asc&limit=1000',
      'GET'
    );
  }

  return readLocal().filter(r =>
    (!r.src || r.src === 'scan') &&
    ['pending', 'open'].includes(r.status)
  );
}


async function outboxRpc(name, body) {
  if (!useSupabase()) {
    throw new Error('Outbox requires Supabase');
  }
  return sbReq(
    'rpc/' + name,
    'POST',
    body,
    'return=representation'
  );
}

async function observeFvgAdmission(barClose, fingerprint) {
  return outboxRpc('observe_fvg06_admission', { p_bar_close: barClose, p_fingerprint: fingerprint });
}

async function enqueueSignalAlert(row, message, photo, fvgAdmission) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Phnom_Penh', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23'
  });
  const at = Number(row.at);
  const minutes = Number(row.valid_minutes) || 120;
  const deadline = Math.min(Number(row.valid_until) || at + minutes * 60000, at + 7 * 86400000);
  const header = [
    'Signal ID: __GOLDBOT_SIGNAL_ID__',
    'Signal Time: ' + format.format(at) + ' UTC+7',
    'Valid Until / Entry Deadline: ' + format.format(deadline) + ' UTC+7'
  ].join('\n');
  const id = await outboxRpc(fvgAdmission ? 'observe_fvg06_admission' : 'enqueue_signal_notification', {
    ...(fvgAdmission ? { p_bar_close: fvgAdmission.barClose, p_fingerprint: fvgAdmission.fingerprint } : {}),
    p_row: row,
    p_message: header + '\n\n' + message,
    p_photo: photo || null
  });

  if (id === 0) return 0;

  if (!Number.isSafeInteger(Number(id)) ||
      Number(id) <= 0 ||
      Array.isArray(id)) {
    throw new Error('Signal enqueue not confirmed');
  }

  return id;
}

// Separate from the signal/outbox transaction. Includes the job being written.
const EVIDENCE_QUEUE_LIMIT = 16;
const evidenceQueue = [];
let evidenceDraining = false;

function queueSignalEvidence(id, build) {
  if (evidenceQueue.length >= EVIDENCE_QUEUE_LIMIT) {
    console.warn('[signal-evidence] dropped queue_full', id);
    return false;
  }
  evidenceQueue.push({ id, build });
  if (!evidenceDraining) {
    evidenceDraining = true;
    setImmediate(() => {
      drainSignalEvidence().catch(() => console.warn('[signal-evidence] drain_failed'));
    });
  }
  return true;
}

async function drainSignalEvidence() {
  try {
    while (evidenceQueue.length) {
      const { id, build } = evidenceQueue[0];
      try {
        if (!useSupabase()) throw new Error('Supabase unavailable');
        const record = { ...build(), signal_id: id };
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await sbReq('signal_evidence?on_conflict=signal_id', 'POST', record,
              'resolution=ignore-duplicates,return=minimal', 2000);
            break;
          } catch (error) {
            const transient = error.status === 429 || error.status >= 500 ||
              error.name === 'AbortError' || error instanceof TypeError;
            if (!transient || attempt === 1) throw error;
            await new Promise(resolve => setTimeout(resolve, 500));
          }
        }
      } catch (_) {
        console.warn('[signal-evidence] write_failed', id);
      } finally {
        evidenceQueue.shift();
      }
    }
  } finally {
    evidenceDraining = false;
  }
}

async function enqueueEntryAlert(id, filledAt, message, closure) {
  const result = await outboxRpc('enqueue_entry_notification', {
    p_id: id, p_filled_at: filledAt, p_message: message,
    p_close_patch: closure?.patch || null, p_close_message: closure?.message || null
  });
  if (typeof result !== 'boolean') throw new Error('Entry enqueue not confirmed');
  return result;
}

async function enqueueVerifiedEntryAlert(id, filledAt, message, provenance, closure) {
  const result = await outboxRpc('enqueue_entry_notification_v2', {
    p_id: id, p_filled_at: filledAt, p_message: message, p_fill_provenance: provenance,
    p_close_patch: closure?.patch || null, p_close_message: closure?.message || null
  });
  if (typeof result !== 'boolean') throw new Error('Verified entry enqueue not confirmed');
  return result;
}

async function enqueueClosureAlert(id, patch, message) {
  const result = await outboxRpc('enqueue_closure_alert', {
    p_id: id,
    p_patch: patch,
    p_message: message
  });

  if (typeof result !== 'boolean') {
    throw new Error('Closure enqueue not confirmed');
  }

  return result;
}

async function claimTelegramOutbox(token) {
  const rows = await outboxRpc('claim_telegram_outbox', {
    p_token: token
  });

  if (!Array.isArray(rows) || rows.length > 1) {
    throw new Error('Invalid outbox claim');
  }

  return rows[0] || null;
}

async function completeTelegramOutbox(id, token, messageId) {
  const rowId = String(id);
  if (!useSupabase() || !/^[1-9]\d*$/.test(rowId) ||
      !Number.isSafeInteger(messageId) || messageId <= 0) {
    throw new Error('Invalid delivery confirmation');
  }
  const patch = { p_id: id, p_token: token, p_message_id: messageId };
  const confirm = () => sbReq('rpc/complete_telegram_outbox', 'POST', patch, 'return=representation', 3000);
  const query = 'telegram_outbox?select=id,status,telegram_message_id&id=eq.' + rowId + '&limit=1';
  const acknowledged = async () => {
    const rows = await sbReq(query, 'GET', undefined, undefined, 3000);
    return Array.isArray(rows) && rows.length === 1 && String(rows[0].id) === rowId &&
      rows[0].status === 'sent' && String(rows[0].telegram_message_id) === String(messageId);
  };
  const transient = error => error.name === 'AbortError' || error.name === 'TypeError' ||
    error.name === 'SyntaxError' || error.status >= 500;
  let result;
  try {
    result = await confirm();
  } catch (error) {
    if (!transient(error)) throw error;
    try {
      // Retry only the database acknowledgement with the same lease fencing token.
      result = await confirm();
    } catch (retryError) {
      if (!transient(retryError)) throw retryError;
    }
  }
  if (result === true || await acknowledged()) return true;
  throw new Error('Delivery confirmation rejected');
}

async function retryTelegramOutbox(id, token, error, retryAfter) {
  const result = await outboxRpc('retry_telegram_outbox', {
    p_id: id,
    p_token: token,
    p_error: String(error || 'Delivery failed').slice(0, 500),
    p_retry_after: Math.max(0, Math.floor(Number(retryAfter) || 0))
  });

  if (result !== true) {
    throw new Error('Retry update rejected');
  }

  return true;
}

module.exports = {
  enqueueSignalAlert, observeFvgAdmission,
  queueSignalEvidence,
  enqueueEntryAlert,
  enqueueVerifiedEntryAlert,
  enqueueClosureAlert,
  claimTelegramOutbox,
  completeTelegramOutbox,
  retryTelegramOutbox,
  listActiveSignals: listActiveSignals,
  insertSignal: insertSignal,
  listSince: listSince,
  listPublishedAnalytics,
  updateSignal: updateSignal
};
