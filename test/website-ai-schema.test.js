'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../lib/analyze.js'), 'utf8');
const fields = [
  ['low', 'ENTRY_LOW_INVALID'],
  ['high', 'ENTRY_HIGH_INVALID'],
  ['stop_loss', 'STOP_LOSS_INVALID'],
  ['tp1', 'TP1_INVALID'],
  ['tp2', 'TP2_INVALID']
];
const immediate = verdict => ({
  verdict, confidence: 65, entry: { low: 100, high: 101 },
  stop_loss: 95, tp1: 105, tp2: 110, pending: null
});

function loadParser(text) {
  const start = text.indexOf('function parseWebsiteSignal(');
  const end = text.indexOf('async function post(', start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(text.slice(start, end) + '\nparseWebsiteSignal;');
}

function schemaCases() {
  const cases = [];
  const invalid = [undefined, null, 0, -1, '', '   ', 'invalid', 'Infinity', true, [], {}];
  for (const verdict of ['BUY', 'SELL']) {
    for (const [field, code] of fields) {
      for (const value of invalid) {
        const input = immediate(verdict);
        const owner = field === 'low' || field === 'high' ? input.entry : input;
        owner[field] = value;
        cases.push({ input, reason: 'INVALID_LEVELS', codes: [code] });
      }
    }
    for (const pending of [{}, [], false, 0, '', { side: 'BUY_LIMIT' }]) {
      cases.push({ input: { ...immediate(verdict), pending }, reason: 'INVALID_LEVELS',
        codes: ['IMMEDIATE_PENDING_NON_NULL'] });
    }
    for (const entry of [null, undefined, {}, { entry_low: 100, entry_high: 101 }]) {
      cases.push({ input: { ...immediate(verdict), entry }, reason: 'INVALID_LEVELS',
        codes: ['ENTRY_LOW_INVALID', 'ENTRY_HIGH_INVALID'] });
    }
    for (const overrides of [{}, { pending: undefined }, { tp2: '110' }, { entry: { low: 101, high: 100 } }]) {
      cases.push({ input: { ...immediate(verdict), ...overrides } });
    }
  }
  cases.push(
    { input: { verdict: 'WAIT', confidence: 30, pending: null } },
    { input: { verdict: 'WAIT', confidence: 30 }, reason: 'INVALID_PENDING' },
    { input: { verdict: 'WAIT', confidence: 65, pending: {
      side: 'SELL_LIMIT', entry_low: 100, entry_high: 101, stop_loss: 104, tp1: 96
    } }, reason: 'INVALID_PENDING' }
  );
  return cases;
}

test('141 audited inputs keep the expected signal values and field codes', () => {
  const parse = loadParser(source);
  const cases = schemaCases();
  assert.equal(cases.length, 141);
  for (const { input, reason, codes } of cases) {
    const text = JSON.stringify(input);
    const diagnostic = {};
    const result = parse(text, diagnostic);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), reason ? null : JSON.parse(text));
    assert.equal(diagnostic.parseFailure, reason);
    assert.deepEqual(diagnostic.invalidLevelCodes && [...diagnostic.invalidLevelCodes], codes);
  }
});

test('all applicable codes reach the Website log without raw response or thinking', async () => {
  const sentinel = 'sensitive-response-marker';
  const credential = 'test-credential-marker';
  const module = { exports: {} };
  const logs = [];
  let requests = 0;
  vm.runInNewContext(source + '\nmodule.exports.post = post;', {
    module, require: () => ({}), process: { env: { FABLE_KEY: credential } },
    AbortController, setTimeout, clearTimeout,
    console: { log: (prefix, line) => logs.push([prefix, line]) },
    fetch: async () => {
      requests++;
      return {
        ok: true, status: 200, headers: { get: () => 'provider-test' },
        json: async () => ({
          stop_reason: 'end_turn', content: [
            { type: 'thinking', thinking: sentinel + '-thinking' },
            { type: 'text', text: JSON.stringify({
              verdict: 'BUY', confidence: 65, entry: { high: sentinel },
              stop_loss: null, tp1: false, tp2: 0, pending: {}
            }) }
          ]
        })
      };
    }
  });
  await assert.rejects(module.exports.post([], 'claude-fable-5-2', 0, '', 32000, {
    requestId: 'request-test'
  }), { code: 'AI_INVALID_RESPONSE' });
  assert.equal(requests, 1);
  assert.equal(logs.length, 1);
  const [prefix, line] = logs[0];
  assert.equal(prefix, '[website-ai-provider]');
  assert.ok(!line.includes(sentinel) && !line.includes(credential));
  const metadata = JSON.parse(line);
  assert.equal(metadata.parseFailure, 'INVALID_LEVELS');
  assert.deepEqual(metadata.invalidLevelCodes, [
    ...fields.map(([, code]) => code), 'IMMEDIATE_PENDING_NON_NULL'
  ]);
  assert.deepEqual(Object.keys(metadata).sort(), [
    'requestId', 'httpStatus', 'providerRequestId', 'stopReason', 'blockTypes',
    'textLength', 'parseFailure', 'invalidLevelCodes', 'errorCode', 'latencyMs'
  ].sort());
});

module.exports = { loadParser, schemaCases };
