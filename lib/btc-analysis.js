'use strict';

const { validateContext } = require('./ai-adaptive');
const { SCHEMA } = require('./ai-knowledge');
const { SYMBOL } = require('./btc-market');

const BTC_SCHEMA = SCHEMA.replace(/^(\{\r?\n)(?=  "verdict":)/m,
  '$1  "symbol": "' + SYMBOL + '",\n');

function validQuote(quote, now) {
  return quote?.symbol === SYMBOL && quote.stale !== true &&
    [quote.bid, quote.ask].every(value => Number.isFinite(value) && value > 0) &&
    quote.bid <= quote.ask && Number.isSafeInteger(quote.at) &&
    quote.at > 0 && quote.at <= now && now - quote.at <= 15000;
}

function validateBtcSignal(raw, market) {
  if (raw?.symbol !== SYMBOL || market.symbol !== SYMBOL ||
      market.quote?.symbol !== SYMBOL) return null;
  const checked = validateContext(raw, market);
  if (!checked.valid) return null;
  const plan = raw.trade_plan;
  if (plan && ![plan.entry_low, plan.entry_high, plan.stop_loss, plan.tp1]
    .every(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-5)) return null;
  return checked;
}

module.exports = { BTC_SCHEMA, validQuote, validateBtcSignal };
