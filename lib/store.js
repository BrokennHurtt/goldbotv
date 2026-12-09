'use strict';
const fs = require('fs');
const path = require('path');

const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || '';
const FILE = path.join(__dirname, '..', 'data', 'signals.json');

function readLocal() {
  try { var v = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(v) ? v : (v ? [v] : []); } catch (e) { return []; }
}
function writeLocal(rows) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(rows));
  } catch (e) { console.error('[store] list failed:', e.message); }
}
async function sbReq(p, method, body) {
  const ctrl = new AbortController();
  const tid = setTimeout(function () { ctrl.abort(); }, 4000);
  try {
    const r = await fetch(SB_URL + '/rest/v1/' + p, {
      method: method,
      headers: {
        apikey: SB_KEY,
        Authorization: 'Bearer ' + SB_KEY,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
    if (!r.ok) throw new Error('sb ' + r.status);
    const t = await r.text();
    return t ? JSON.parse(t) : [];
  } finally {
    clearTimeout(tid);
  }
}

async function insertSignal(row) {
  if (SB_URL && SB_KEY) {
    try { await sbReq('signals', 'POST', row); return 'supabase'; } catch (e) { console.error('[store] insert failed:', e.message); }
  }
  const rows = readLocal();
  row.id = rows.length ? Number(rows[rows.length - 1].id) + 1 : 1;
  rows.push(row);
  writeLocal(rows);
  return 'json';
}

async function listSince(since) {
  if (SB_URL && SB_KEY) {
    try { return await sbReq('signals?select=*&at=gte.' + since + '&order=at.desc&limit=1000', 'GET'); } catch (e) { console.error('[store] list failed:', e.message); }
  }
  return readLocal().filter(function (r) { return Number(r.at) >= since; });
}

async function updateSignal(id, patch) {
  if (SB_URL && SB_KEY) {
    try { await sbReq('signals?id=eq.' + id, 'PATCH', patch); return 'supabase'; } catch (e) { console.error('[store] update failed:', e.message); }
  }
  const rows = readLocal();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i].id) === String(id)) { Object.assign(rows[i], patch); break; }
  }
  writeLocal(rows);
  return 'json';
}

module.exports = { insertSignal: insertSignal, listSince: listSince, updateSignal: updateSignal };