const S = require('./lib/scanner');
const fs = require('fs');
const mock = {
  verdict: 'SELL', confidence: 82,
  entry: '3540.50', entry_low: 3538.4, entry_high: 3542.0,
  stop_loss: 3548.0, tp1: 3528.0, tp2: 3518.0,
  rr_tp1: 1.6, rr_tp2: 2.8, engines_agree: true,
  macro: { stance: 'bearish', text: 'H1 LH/LL, BOS 3526.8, price under EMA50 3547.4, ADX 24 rising.' },
  rationale: 'M15 pullback into FVG 3539-3541, rejection wick, RSI 68 rolling over.'
};
(async () => {
  const g = S.gate(mock);
  console.log('gate', JSON.stringify(g));
  const cd = S.cardData(mock, 'FVG');
  const png = await require('./lib/card').makeCard(cd);
  fs.writeFileSync('selftest-card.png', png);
  console.log('card', png.length, 'bytes -> selftest-card.png');
  if (process.argv.indexOf('--send') > -1) {
    await S.sendPhoto(png, S.caption(cd));
    console.log('SENT to Telegram');
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
