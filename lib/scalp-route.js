'use strict';
const scalp = require('./scalp');
const jobs = {};

async function auth(req, checkKey) {
  try {
    const k = await checkKey(req.headers['x-access-key']);
    if (!k) return false;
    if (typeof k === 'object' && k.ok === false) return false;
    return true;
  } catch (e) { return false; }
}
function nid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
function cleanup() {
  const now = Date.now();
  Object.keys(jobs).forEach(function (k) { if (now - jobs[k].at > 600000) delete jobs[k]; });
}

async function handle(req, res, pathname, u, send, checkKey) {
  try {
    if (pathname === '/api/scalp/ping') return send(res, 200, { ok: true, t: Date.now() });
    if (!(await auth(req, checkKey))) return send(res, 401, { error: 'key required' });
    const url = u || new URL(req.url, 'http://127.0.0.1');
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
