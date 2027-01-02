'use strict';

const BASE = 'https://data-api.binance.vision/api/v3/';
const SYMBOL = 'BTCUSDT';
const frames = { M5: ['5m', 300000], M15: ['15m', 900000], H1: ['1h', 3600000], H4: ['4h', 14400000] };
const MAX_AGE = 15000;
const number = x => typeof x === 'number' || (typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x)) ? Number(x) : NaN;

function createBtcMarket({ fetchData = (...args) => fetch(...args), now = Date.now } = {}) {
  const cache = new Map();
  let providerRetryAt = 0;
  async function shared(key, ttl, endpoint, parse) {
    let state = cache.get(key);
    if (!state) { state = {}; cache.set(key, state); }
    const time = now();
    if (state.value && time - state.at < ttl) return state.value;
    if (state.flight) return state.flight;
    if (time < Math.max(providerRetryAt, state.retryAt || 0)) throw new Error('BTC provider backoff');
    state.flight = (async () => {
      try {
        const response = await fetchData(BASE + endpoint, { signal: AbortSignal.timeout(4500), redirect: 'error' });
        if (!response.ok) {
          if (response.status === 429 || response.status === 418) {
            const retry = Number(response.headers.get('retry-after'));
            providerRetryAt = Math.max(providerRetryAt, now() + (retry > 0 ? retry * 1000 :
              response.status === 418 ? 120000 : 30000));
          }
          throw new Error('BTC provider unavailable');
        }
        const parsed = parse(await response.json(), now());
        state.value = parsed;
        state.at = now();
        state.failures = 0;
        state.retryAt = 0;
        return parsed;
      } catch (error) {
        state.failures = (state.failures || 0) + 1;
        state.retryAt = now() + Math.min(30000, 1000 * 2 ** Math.min(state.failures, 5));
        throw error;
      } finally { state.flight = null; }
    })();
    return state.flight;
  }
  async function quote() {
    const value = await shared('quote', 2500, 'ticker/24hr?symbol=' + SYMBOL, (r, time) => {
      const bid = number(r?.bidPrice), ask = number(r?.askPrice), at = r?.closeTime;
      if (r?.symbol !== SYMBOL || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid ||
          !Number.isSafeInteger(at) || time - at < -1000 || time - at > MAX_AGE) throw new Error('Invalid BTC quote');
      return { symbol: SYMBOL, bid, ask, price: bid, at: Math.min(at, time), sourceAt: at, stale: false, marketState: 'open' };
    });
    if (now() - value.at > MAX_AGE) throw new Error('Stale BTC quote');
    return value;
  }
  async function candles(tf) {
    if (!Object.hasOwn(frames, tf)) throw new Error('Unsupported BTC timeframe');
    const [interval, span] = frames[tf];
    return shared(tf, 12000, 'klines?symbol=' + SYMBOL + '&interval=' + interval + '&limit=200', (rows, time) => {
      if (!Array.isArray(rows) || rows.length < 80 || rows.length > 200) throw new Error('Invalid BTC candle count');
      return rows.map((row, i) => {
        if (!Array.isArray(row) || row.length < 7) throw new Error('Malformed BTC candle');
        const [start, rawO, rawH, rawL, rawC, rawV, end] = row;
        const [o,h,l,c,v] = [rawO,rawH,rawL,rawC,rawV].map(number);
        if (!Number.isSafeInteger(start) || start <= 0 || start % span || start > time ||
            end !== start + span - 1 || (i && rows[i-1][0] + span !== start) ||
            ![o,h,l,c,v].every(Number.isFinite) || l <= 0 || l > Math.min(o,c) ||
            h < Math.max(o,c) || v < 0) throw new Error('Invalid BTC candle');
        if (i === rows.length - 1 && time - (end + 1) > span) throw new Error('Stale BTC candles');
        return { t: start / 1000, o,h,l,c,v };
      });
    });
  }
  return { quote, candles };
}

module.exports = { ...createBtcMarket(), createBtcMarket, SYMBOL, frames };
