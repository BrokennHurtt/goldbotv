require('./lib/envload')();
const B = (process.env.FABLE_BASE_URL || '').replace(/\/+$/, '');
const K = process.env.FABLE_KEY;
(async function () {
  const r = await fetch(B + '/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': K, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-fable-5-2', max_tokens: 60, system: 'Reply with one word.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK' }] }] })
  });
  console.log('status', r.status);
  console.log((await r.text()).slice(0, 400));
})();
