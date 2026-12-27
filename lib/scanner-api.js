'use strict';
const scanner = require('./scanner');

async function handle(req, res, pathname, u, send) {
  try {
    scanner.load();
    if (pathname === '/api/scan/start') return send(res, 200, scanner.start());
    if (pathname === '/api/scan/stop') return send(res, 200, scanner.stop());
    if (pathname === '/api/scan/status') return send(res, 200, scanner.status());
    if (pathname === '/api/scan/once') {
      const r = await scanner.scanOnce({ force: true });
      if (r && r.action === 'busy') {
        return send(res, 200, { action: 'busy', message: 'Scan already running' });
      }
      if (!r || !r.out || !r.out.signal) {
        return send(res, 200, { action: r ? r.action : 'none' });
      }
      return send(res, 200, {
        action: r.action,
        verdict: r.out.signal.verdict,
        score: r.out.signal.score,
        level: r.out.signal.level,
        levelName: r.out.signal.levelName,
        ...scanner.presentation(r.out, r.out.signal),
        indicators: r.out.indicators
      });
    }
    return send(res, 200, { error: 'unknown scan path: ' + pathname });
  } catch (e) {
    return send(res, 500, { error: 'scan: ' + String((e && e.message) || e) });
  }
}

function boot() {
  try {
    const sc = require('./scanner');
    sc.load();
    if (sc.status().running || process.env.SCAN_AUTOSTART === '1') sc.start();
  } catch (e) { console.error('[scan] boot failed:', e.message); }
}

module.exports = { handle: handle, boot: boot };
