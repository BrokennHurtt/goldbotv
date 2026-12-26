'use strict';

let minute = -1;
let count = 0;
const LIMIT = 60;

// Callers supply named operational fields only, never provider payloads or raw errors.
function emit(event, fields) {
  const now = Date.now();
  const bucket = Math.floor(now / 60000);
  if (bucket !== minute) {
    minute = bucket;
    count = 0;
  }
  if (count >= LIMIT) return;
  count++;
  console.info(JSON.stringify({ source: 'goldbot', event, at: now, ...fields }));
}

function errorKind(error) {
  const message = String(error?.message ?? '');
  if (/budget denied/i.test(message)) return 'credit_denied';
  if (/budget/i.test(message)) return 'credit_unavailable';
  if (/\b429\b/.test(message)) return 'rate_limited';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (/stale/i.test(message)) return 'stale';
  if (/duplicate/i.test(message)) return 'duplicate';
  if (/future/i.test(message)) return 'future';
  if (/invalid|malformed|missing OHLC/i.test(message)) return 'invalid_data';
  if (/empty|no closed/i.test(message)) return 'empty';
  return 'unavailable';
}

module.exports = { emit, errorKind };
