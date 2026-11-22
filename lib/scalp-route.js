'use strict';
const scalp = require('./scalp');

async function auth(req, checkKey) {
  try {
    const k = await checkKey(req.headers['x-access-key']);
    if (!k) return false;
    if (typeof k === 'object' && k.ok === false) return false;
    return true;
  } catch (e) { return false; }
}

async function handle(req, res, send, checkKey) {
  if (!(await auth(req, checkKey))) return send(res, 401, { error: 'key required' });
  try {
    const out = await scalp.analyzeScalp(process.env.SCALP_SYMBOL || 'XAUUSD');
    return send(res, 200, out);
  } catch (e) {
    return send(res, 200, { error: e.message });
  }
}

module.exports = { handle: handle };
