'use strict';

async function reserveTwelveCredit(kind) {
  if (!['strategy', 'tracker'].includes(kind)) {
    throw new Error('Invalid budget category');
  }

  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_KEY || '';

  if (!url || !key) {
    throw new Error('Budget storage unavailable');
  }

  const res = await fetch(
    url + '/rest/v1/rpc/reserve_twelve_credit',
    {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p_kind: kind }),
      signal: AbortSignal.timeout(10000)
    }
  );

  if (!res.ok) {
    throw new Error('Budget RPC HTTP ' + res.status);
  }

  const allowed = await res.json();

  if (allowed !== true) {
    throw new Error('Twelve Data budget denied: ' + kind);
  }

  return true;
}

module.exports = { reserveTwelveCredit };
