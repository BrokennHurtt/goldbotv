'use strict';

function validateAdaptive(raw) {
  const fail = reason => ({
    valid: false,
    reason,
    signal: null
  });

  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return fail('INVALID_OBJECT');

  const { verdict, rationale, trade_plan: p } = raw;

  if (!['BUY', 'SELL', 'WAIT'].includes(verdict))
    return fail('INVALID_VERDICT');

  if (typeof rationale !== 'string' || !rationale.trim())
    return fail('MISSING_RATIONALE');

  if (verdict === 'WAIT' && p === null) {

    return { valid: true, signal: raw };
  }

  if (!p || typeof p !== 'object')
    return fail('MISSING_TRADE_PLAN');

  if (!['LIMIT', 'MARKET_REFERENCE'].includes(p.order_type))
    return fail('INVALID_ORDER_TYPE');

  if (!['BUY','SELL'].includes(p.side))
    return fail('INVALID_SIDE');

  if (verdict === 'WAIT' && p.order_type !== 'LIMIT')
    return fail('INVALID_WAIT_PLAN');

  if (verdict !== 'WAIT' &&
      (p.side !== verdict || p.order_type !== 'MARKET_REFERENCE'))
    return fail('INVALID_TRADE_PLAN');

  const { entry_low, entry_high, stop_loss, tp1 } = p;

  if (![entry_low, entry_high, stop_loss, tp1]
      .every(v => typeof v === 'number' &&
        Number.isFinite(v) && v > 0))
    return fail('INVALID_PRICE');

  if (entry_low > entry_high)
    return fail('INVALID_ENTRY_ZONE');

  if (p.side === 'BUY' &&
      !(stop_loss < entry_low && tp1 > entry_high))
    return fail('INVALID_BUY_GEOMETRY');

  if (p.side === 'SELL' &&
      !(stop_loss > entry_high && tp1 < entry_low))
    return fail('INVALID_SELL_GEOMETRY');

  if (Object.hasOwn(p, 'tp2'))
    return fail('TP2_NOT_ALLOWED');

  const entry = (entry_low + entry_high) / 2;
  const risk = Math.abs(entry - stop_loss);
  const reward = Math.abs(tp1 - entry);

  return {
    valid: true,
    signal: raw,
    risk,
    reward,
    rr: reward / risk
  };
}

module.exports = { validateAdaptive };

function validateContext(raw, market) {
  const checked = validateAdaptive(raw);
  if (!checked.valid) return checked;
  const fail = reason => ({valid:false, reason, signal:null});

  if (Object.hasOwn(raw,'tp2') || Object.hasOwn(raw,'confidence'))
    return fail('UNSUPPORTED_FIELD');

  if (typeof raw.market_regime !== 'string' ||
      !raw.market_regime.trim())
    return fail('MISSING_REGIME');

  if (!Array.isArray(raw.evidence))
    return fail('INVALID_EVIDENCE');

  if (raw.trade_plan !== null && !raw.evidence.length)
    return fail('MISSING_EVIDENCE');

  for (const e of raw.evidence) {
    if (!e || !['H4','H1','M15','M5'].includes(e.tf))
      return fail('INVALID_TIMEFRAME');

    const at = Date.parse(e.timestamp);
    if (!Number.isFinite(at) ||
        !market.candles[e.tf]?.some(c => c.at === at))
      return fail('UNKNOWN_CANDLE');

    if (typeof e.concept !== 'string' || !e.concept.trim() ||
        typeof e.description !== 'string' || !e.description.trim())
      return fail('INVALID_EVIDENCE');
  }

  if (raw.verdict === 'WAIT' && raw.trade_plan === null) return checked;

  const p = raw.trade_plan;
  const {bid,ask} = market.quote;

  if (![bid,ask].every(v => Number.isFinite(v) && v > 0) || bid > ask)
    return fail('INVALID_QUOTE');

  if (!Number.isInteger(p.valid_minutes) || p.valid_minutes <= 0)
    return fail('INVALID_EXPIRY');

  if (typeof raw.invalidation !== 'string' || !raw.invalidation.trim())
    return fail('MISSING_INVALIDATION');

  const buy = p.side === 'BUY';
  const price = buy ? ask : bid;

  if (p.order_type === 'LIMIT') {
    if (buy ? p.entry_high >= price : p.entry_low <= price)
      return fail('INVALID_LIMIT_LOCATION');
  } else if (price < p.entry_low || price > p.entry_high) {
    return fail('PRICE_OUTSIDE_ENTRY');
  }

  return checked;
}

module.exports.validateContext = validateContext;
