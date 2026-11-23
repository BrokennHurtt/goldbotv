require('./lib/envload')();
const B = (process.env.FABLE_BASE_URL || '').replace(/\/+$/, '');
const K = process.env.FABLE_KEY;
(async function () {
  const r = await fetch(B + '/v1/models', { headers: { 'x-api-key': K, 'anthropic-version': '2023-06-01' } });
  console.log('status', r.status);
  const t = await r.text();
  console.log(t.slice(0, 900));
})();
