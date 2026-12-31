'use strict';

const { randomBytes } = require('node:crypto');

const COOKIE = '__Host-goldbot-analysis';
const TTL = 8 * 60 * 60 * 1000;
const LIMIT = 128;

function createAnalysisSessions({ now = Date.now } = {}) {
  const sessions = new Map();
  const authorizedRoute = (route, method) =>
    (route === '/api/analyze' && (method === 'GET' || method === 'POST')) ||
    (route === '/api/free' && method === 'GET');

  // Neither top-level navigations nor cross-origin forms can submit this header.
  // No CORS allowance is installed for these endpoints.
  const sameOrigin = req => req.headers['sec-fetch-site'] === 'same-origin' &&
    req.headers['x-goldbot-analysis'] === '1';

  function token(req) {
    const fields = (req.headers.cookie || '').split(';').map(part => part.trim())
      .filter(part => part.startsWith(COOKIE + '='));
    if (fields.length !== 1) return null;
    const value = fields[0].slice(COOKIE.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  function setCookie(res, value, seconds) {
    res.setHeader('Set-Cookie', COOKIE + '=' + value +
      '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds);
  }

  function active(req, enabled) {
    if (!enabled || !sameOrigin(req)) return false;
    const value = token(req);
    const expires = sessions.get(value);
    if (expires > now()) return true;
    if (value) sessions.delete(value);
    return false;
  }

  function issue(req, res) {
    if (!sameOrigin(req)) return;
    for (const [value, expires] of sessions) if (expires <= now()) sessions.delete(value);
    sessions.delete(token(req));
    if (sessions.size >= LIMIT) sessions.delete(sessions.keys().next().value);
    const value = randomBytes(32).toString('base64url');
    sessions.set(value, now() + TTL);
    setCookie(res, value, TTL / 1000);
    res.setHeader('X-Goldbot-Session', 'active');
  }

  function logout(req, res) {
    sessions.delete(token(req));
    setCookie(res, '', 0);
  }
  return {authorizedRoute, sameOrigin, active, issue, logout};
}

module.exports = {createAnalysisSessions};
