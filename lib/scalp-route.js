'use strict';
const scalp = require('./scalp');
const jobs = {};

function nid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
function cleanup() {
  const now = Date.now();
  Object.keys(jobs).forEach(function (k) { if (now - jobs[k].at > 600000) delete jobs[k]; });
}

async function handle(req, res, pathname, u, send, checkKey) {
  try {
    const url = u || new URL(req.url, 'http://127.0.0.1');
    if (pathname === '/api/scalp/ping') return send(res, 200, { ok: true, t: Date.now() });

    const key = req.headers['x-access-key'] || url.searchParams.get('k') || '';
    let reason = 'ok';
    try {
      const k = await checkKey(key);
      if (!k) reason = 'wrong';
      else if (typeof k === 'object' && k.ok === false) {
        const exp = k.exp ? Date.parse(k.exp) : NaN;
        reason = isFinite(exp) && exp < Date.now() ? 'expired' : 'wrong';
      }
    } catch (e) { reason = 'wrong'; }
    if (reason !== 'ok') return send(res, 401, { error: reason === 'expired' ? 'key expired' : 'wrong key', reason: reason });

    cleanup();
    if (pathname === '/api/scalp/start') {
      const id = nid();
      jobs[id] = { at: Date.now(), status: 'running', data: null, error: null };
      scalp.analyzeScalp(process.env.SCALP_SYMBOL || 'XAUUSD')
        .then(function (out) { jobs[id].status = 'done'; jobs[id].data = out; })
        .catch(function (e) { jobs[id].status = 'error'; jobs[id].error = String((e && e.message) || e); });
      return send(res, 200, { id: id });
    }
    if (pathname === '/api/scalp/result') {
      const id = url.searchParams.get('id') || '';
      const j = jobs[id];
      if (!j) return send(res, 200, { status: 'missing' });
      return send(res, 200, { status: j.status, data: j.data, error: j.error });
    }
    return send(res, 200, { error: 'unknown scalp path: ' + pathname });
  } catch (e) {
    try { return send(res, 500, { error: 'scalp: ' + String((e && e.message) || e) }); } catch (x) {}
  }
}

module.exports = { handle: handle };
