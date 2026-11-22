'use strict';
const scanner = require('./scanner');

function boot() {
  try { scanner.resume(); } catch (e) {}
}

async function auth(req, checkKey) {
  try {
    const k = await checkKey(req.headers['x-access-key']);
    if (!k) return 'wrong';
    if (typeof k === 'object' && k.ok === false) {
      const exp = k.exp ? Date.parse(k.exp) : NaN;
      return isFinite(exp) && exp < Date.now() ? 'expired' : 'wrong';
    }
    return 'ok';
  } catch (e) { return 'wrong'; }
}

async function handle(req, res, pathname, u, send, checkKey) {
  const url = u || new URL(req.url, 'http://127.0.0.1');
  const _rs = await auth(req, checkKey);
  if (_rs !== 'ok') return send(res, 401, { error: _rs === 'expired' ? 'key expired' : 'wrong key', reason: _rs });

  if (pathname === '/api/scanner/status') return send(res, 200, scanner.status());
  if (pathname === '/api/scanner/on') return send(res, 200, scanner.start());
  if (pathname === '/api/scanner/off') return send(res, 200, scanner.stop());
  if (pathname === '/api/scanner/log') return send(res, 200, { log: scanner.status().log });

  if (pathname === '/api/scanner/config') {
    const patch = {};
    const r = url.searchParams.get('rsi');
    const f = url.searchParams.get('fvg');
    if (r === '0' || r === '1') patch.RSI = (r === '1');
    if (f === '0' || f === '1') patch.FVG = (f === '1');
    return send(res, 200, scanner.setFilters(patch));
  }

  if (pathname === '/api/scanner/run') {
    const name = (url.searchParams.get('f') || 'RSI').toUpperCase() === 'FVG' ? 'FVG' : 'RSI';
    const dry = url.searchParams.get('dry') === '1';
    try {
      const out = await scanner.runFilter(name, { force: true, dry: dry });
      return send(res, 200, {
        ok: true, filter: name, dry: dry,
        result: { triggered: out.triggered, sent: out.sent, why: out.why, detail: out.detail, card: out.card || null, bytes: out.bytes || 0 }
      });
    } catch (e) {
      return send(res, 200, { ok: false, error: e.message });
    }
  }

  return send(res, 404, { error: 'not found' });
}

module.exports = { handle: handle, boot: boot };
